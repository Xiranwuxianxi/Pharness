use serde_json::{json, Value};
use std::{fs, io::Read, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Bounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(Clone, Copy)]
struct WorkArea {
    bounds: Bounds,
    scale: f64,
}

impl From<Monitor> for WorkArea {
    fn from(monitor: Monitor) -> Self {
        let area = monitor.work_area();
        Self {
            bounds: Bounds {
                x: area.position.x,
                y: area.position.y,
                width: area.size.width,
                height: area.size.height,
            },
            scale: monitor.scale_factor(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Placement {
    bounds: Bounds,
    title_offset: u32,
    maximized: bool,
}

impl Placement {
    fn parse(bytes: &[u8]) -> Option<Self> {
        let data: Value = serde_json::from_slice(bytes).ok()?;
        let number = |key: &str| data[key].as_u64()?.try_into().ok();
        let width: u32 = number("width")?;
        let height: u32 = number("height")?;
        let title_offset = number("titleOffset")?;
        if width == 0
            || height == 0
            || width > i32::MAX as u32
            || height > i32::MAX as u32
            || title_offset >= height
        {
            return None;
        }
        Some(Self {
            bounds: Bounds {
                x: data["x"].as_i64()?.try_into().ok()?,
                y: data["y"].as_i64()?.try_into().ok()?,
                width,
                height,
            },
            title_offset,
            maximized: data["maximized"].as_bool()?,
        })
    }

    fn json(self) -> Value {
        json!({
            "x": self.bounds.x, "y": self.bounds.y,
            "width": self.bounds.width, "height": self.bounds.height,
            "titleOffset": self.title_offset, "maximized": self.maximized
        })
    }
}

fn centered(area: Bounds, size: (u32, u32), frame: (u32, u32)) -> Bounds {
    let (width, height) = size;
    Bounds {
        x: area
            .x
            .saturating_add((area.width.saturating_sub(width.saturating_add(frame.0)) / 2) as i32),
        y: area.y.saturating_add(
            (area.height.saturating_sub(height.saturating_add(frame.1)) / 2) as i32,
        ),
        width,
        height,
    }
}

fn first_placement(area: WorkArea, frame: (u32, u32)) -> Placement {
    let width = f64::from(area.bounds.width) / area.scale;
    let height = f64::from(area.bounds.height) / area.scale;
    let pixels = |logical: f64| (logical * area.scale).round() as u32;
    let size = (
        pixels((width * 0.86).clamp(1100.0, 1680.0)),
        pixels((height * 0.86).clamp(700.0, 1050.0)),
    );
    Placement {
        bounds: centered(area.bounds, size, frame),
        title_offset: pixels(16.0),
        maximized: width < 1366.0,
    }
}

fn title_visible(placement: Placement, area: WorkArea) -> bool {
    let window = placement.bounds;
    let monitor = area.bounds;
    let title_y = i64::from(window.y) + i64::from(placement.title_offset);
    let left = i64::from(window.x.max(monitor.x));
    let right = (i64::from(window.x) + i64::from(window.width))
        .min(i64::from(monitor.x) + i64::from(monitor.width));
    // Leave enough of the title bar on screen to move the window.
    right - left >= (96.0 * area.scale).ceil() as i64
        && title_y >= i64::from(monitor.y)
        && title_y < i64::from(monitor.y) + i64::from(monitor.height)
}

fn saved_placement(bytes: &[u8], areas: &[WorkArea]) -> Option<Placement> {
    Placement::parse(bytes).filter(|&saved| areas.iter().any(|&area| title_visible(saved, area)))
}

fn frame_size(window: &WebviewWindow, scale: f64) -> Option<(u32, u32)> {
    let outer = window.outer_size().ok()?;
    let inner = window.inner_size().ok()?;
    let ratio = scale / window.scale_factor().ok()?;
    let pixels = |n| (f64::from(n) * ratio).round() as u32;
    Some((
        pixels(outer.width.saturating_sub(inner.width)),
        pixels(outer.height.saturating_sub(inner.height)),
    ))
}

fn read_placement(window: &WebviewWindow) -> Option<Placement> {
    let pos = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    let scale = window.scale_factor().ok()?;
    let title_offset = window.inner_position().ok().and_then(|inner| {
        let gap = i64::from(inner.y) - i64::from(pos.y);
        (gap > 0).then_some((gap / 2) as u32)
    });
    Some(Placement {
        bounds: Bounds {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
        },
        title_offset: title_offset.unwrap_or((16.0 * scale).round() as u32),
        maximized: window.is_maximized().ok()?,
    })
}

fn state_path(app: &AppHandle) -> Option<PathBuf> {
    // Use the same per-user directory as the embedded service.
    let base = if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA")
    } else if cfg!(target_os = "linux") {
        std::env::var_os("XDG_DATA_HOME")
    } else {
        None
    };
    let base = base
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .or_else(|| app.path().local_data_dir().ok())?;
    let base = if base.is_absolute() {
        base
    } else {
        app.path().resource_dir().ok()?.join(base)
    };
    Some(base.join("Pharness").join("window-state.json"))
}

pub(super) struct WindowState {
    path: Option<PathBuf>,
    last: Mutex<Option<Placement>>,
}

impl WindowState {
    pub(super) fn restore(app: &AppHandle, window: &WebviewWindow) -> Self {
        let path = state_path(app);
        let saved = path.as_ref().and_then(|path| {
            let mut bytes = Vec::new();
            fs::File::open(path)
                .ok()?
                .take(1025)
                .read_to_end(&mut bytes)
                .ok()?;
            if bytes.len() > 1024 {
                return None;
            }
            let areas = window
                .available_monitors()
                .ok()?
                .into_iter()
                .map(WorkArea::from)
                .collect::<Vec<_>>();
            saved_placement(&bytes, &areas)
        });
        let initial = saved.or_else(|| {
            let area = WorkArea::from(window.primary_monitor().ok()??);
            Some(first_placement(
                area,
                frame_size(window, area.scale).unwrap_or_default(),
            ))
        });
        if let Some(placement) = initial {
            let bounds = placement.bounds;
            let _ = window.set_position(PhysicalPosition::new(bounds.x, bounds.y));
            let _ = window.set_size(PhysicalSize::new(bounds.width, bounds.height));
            if placement.maximized {
                let _ = window.maximize();
            }
        }
        Self {
            path,
            last: Mutex::new(initial),
        }
    }

    pub(super) fn observe(&self, window: &WebviewWindow) {
        if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(true) {
            return;
        }
        let Some(current) = read_placement(window) else {
            return;
        };
        let area = current
            .maximized
            .then(|| window.current_monitor().ok().flatten().map(WorkArea::from))
            .flatten();
        let mut last = super::lock(&self.last);
        // Maximizing changes the reported bounds, but the window still needs its normal size.
        let mut placement = if current.maximized {
            last.unwrap_or(current)
        } else {
            current
        };
        if let Some(area) = area.filter(|&area| !title_visible(placement, area)) {
            let size = (placement.bounds.width, placement.bounds.height);
            placement.bounds = centered(area.bounds, size, (0, 0));
            placement.title_offset = (16.0 * area.scale).round() as u32;
        }
        placement.maximized = current.maximized;
        *last = Some(placement);
    }

    pub(super) fn save(&self, window: Option<&WebviewWindow>) {
        if let Some(window) = window {
            self.observe(window);
        }
        if let (Some(path), Some(placement)) = (&self.path, *super::lock(&self.last)) {
            let temp = path.with_extension("tmp");
            if let Some(dir) = path.parent() {
                let _ = fs::create_dir_all(dir);
            }
            if fs::write(&temp, placement.json().to_string()).is_ok() {
                let _ = fs::rename(&temp, path);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(x: i32, y: i32, width: u32, height: u32, scale: f64) -> WorkArea {
        WorkArea {
            bounds: Bounds {
                x,
                y,
                width,
                height,
            },
            scale,
        }
    }

    #[test]
    fn small_work_area_maximizes_in_logical_pixels() {
        let small = first_placement(area(0, 0, 1920, 1200, 1.5), (0, 0));
        assert!(small.maximized);
        assert_eq!((small.bounds.width, small.bounds.height), (1651, 1050));
        assert!(!first_placement(area(0, 0, 1366, 768, 1.0), (0, 0)).maximized);
    }

    #[test]
    fn ordinary_work_area_centers_the_frame() {
        let ordinary = first_placement(area(48, 0, 1872, 1040, 1.0), (16, 38));
        assert!(!ordinary.maximized);
        assert_eq!(
            ordinary.bounds,
            Bounds {
                x: 171,
                y: 54,
                width: 1610,
                height: 894
            }
        );
    }

    #[test]
    fn four_k_caps_the_logical_size_at_either_scale() {
        for (scale, width, height) in [(1.0, 1680, 1050), (2.0, 3302, 1815)] {
            let placement = first_placement(area(0, 0, 3840, 2110, scale), (0, 0));
            assert_eq!(
                (placement.bounds.width, placement.bounds.height),
                (width, height)
            );
            assert!(!placement.maximized);
        }
    }

    #[test]
    fn removed_display_and_offscreen_title_require_a_fresh_placement() {
        let primary = area(0, 40, 1920, 1040, 1.0);
        let secondary = area(-1600, 0, 1600, 900, 1.0);
        let saved = first_placement(secondary, (0, 0));
        let json = saved.json().to_string();
        assert_eq!(
            saved_placement(json.as_bytes(), &[primary, secondary]),
            Some(saved)
        );
        assert_eq!(saved_placement(json.as_bytes(), &[primary]), None);
        let mut obscured = first_placement(primary, (0, 0));
        obscured.bounds.y = 0;
        assert!(!title_visible(obscured, primary));
    }

    #[test]
    fn corrupt_or_partial_window_state_is_ignored() {
        let primary = area(0, 0, 1920, 1040, 1.0);
        let mut data = first_placement(primary, (0, 0)).json();
        assert!(saved_placement(b"{", &[primary]).is_none());
        data.as_object_mut().unwrap().remove("maximized");
        assert!(saved_placement(data.to_string().as_bytes(), &[primary]).is_none());
        data["maximized"] = json!(true);
        data["width"] = json!(-1);
        assert!(saved_placement(data.to_string().as_bytes(), &[primary]).is_none());
    }
}
