use std::ffi::c_void;
use tauri::WebviewWindow;
use windows::core::{IUnknown, IUnknown_Vtbl, Interface, GUID, HRESULT};

// Minimal binding from WebView2.h for ICoreWebView2_19. Tauri exposes the
// controller, but does not re-export the versioned WebView2 interfaces.
#[repr(transparent)]
#[derive(Clone)]
struct ICoreWebView2_19(IUnknown);

#[repr(C)]
struct MemoryVtable {
    base: IUnknown_Vtbl,
    // ICoreWebView2 through ICoreWebView2_18 append 116 methods after IUnknown.
    inherited: [unsafe extern "system" fn(); 116],
    get_memory_usage_target_level: unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT,
    put_memory_usage_target_level: unsafe extern "system" fn(*mut c_void, i32) -> HRESULT,
}

// SAFETY: The wrapper has the layout and lifetime semantics of IUnknown.
// QueryInterface must return this specific SDK interface before use of its vtable.
unsafe impl Interface for ICoreWebView2_19 {
    type Vtable = MemoryVtable;
    const IID: GUID = GUID::from_u128(0x6921f954_79b0_437f_a997_c85811897c68);
}

const NORMAL: i32 = 0;
const LOW: i32 = 1;

pub(super) fn sync(window: &WebviewWindow) {
    let (Ok(visible), Ok(minimized)) = (window.is_visible(), window.is_minimized()) else {
        return;
    };
    let target = if visible && !minimized { NORMAL } else { LOW };
    let _ = window.with_webview(move |webview| {
        // Tauri runs this callback on the webview's UI thread. Older runtimes
        // can lack ICoreWebView2_19, in which case WebView2 keeps its default.
        unsafe {
            let Ok(view) = webview.controller().CoreWebView2() else {
                return;
            };
            let Ok(memory) = view.cast::<ICoreWebView2_19>() else {
                return;
            };
            let raw = memory.as_raw();
            let vtable = memory.vtable();
            let mut current = NORMAL;
            if (vtable.get_memory_usage_target_level)(raw, &mut current).is_ok()
                && current != target
            {
                let _ = (vtable.put_memory_usage_target_level)(raw, target);
            }
        }
    });
}
