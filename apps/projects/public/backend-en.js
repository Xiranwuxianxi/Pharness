// Backend & Rust Chinese user-facing messages mapped to English.
// Exact matches are checked before pattern rules.

export const BACKEND_EN = {
  'Bot 不存在': 'Bot does not exist.',
  'Bot 名称需为 1 至 80 个字符': 'Bot name must contain 1 to 80 characters.',
  'Bot 指令过长': 'Bot instructions are too long.',
  '无效的 Bot 模型': 'Invalid bot model.',
  '工作目录路径无效': 'Invalid working directory path.',
  '定时规则不存在': 'Schedule does not exist.',
  'Bot 正在运行，请稍候': 'Bot is running. Please wait.',
  '定时规则或时区无效，请检查后重试': 'Invalid schedule or time zone. Please check and try again.',
  '一次性时间已过': 'The one-time schedule is in the past.',
  '上一次运行尚未结束': 'The previous run has not finished.',
  '冷却时间内，已跳过本次运行': 'Run skipped during the cooldown period.',
  '已达到每日运行上限，已跳过本次运行': 'Run skipped because the daily limit was reached.',
  'Bot 需要先允许访问工作目录，或改用 API 模型': 'Allow access to the working directory first, or use an API model.',
  '对话正在回复中，已跳过本次运行': 'Run skipped because the conversation is awaiting a reply.',
  '（手动运行）': '(Manual run)',
  '（定时运行：': '(Scheduled run: ',
  // cast-output.mjs
  '助手执行超时，进程已被终止': 'Assistant timed out and the process was terminated.',
  '未知错误': 'Unknown error.',

  // cast.mjs
  'agent-cast 需要 Python 3，请安装后重新扫描': 'agent-cast requires Python 3. Please install it and scan again.',
  '未发现 Python，agent-cast 暂不可用': 'Python was not found; agent-cast is currently unavailable.',
  'Pi 直连仅支持文本，请改用图片识别文字': 'Pi Direct only supports text. Please use OCR text extraction instead.',
  '图片格式不支持': 'Unsupported image format.',
  '请输入 1 至 16000 个字符': 'Please enter 1 to 16000 characters.',
  '请重新扫描本机助手': 'Please rescan local assistants.',
  '[Pharness 提醒] 运行检查发现异常：回答期间工作目录有文件变动，或助手没有正常答完。变动可能来自你或其他程序，也可能是助手越过了只读要求。请先核对目录改动和回答是否完整。':
    '[Pharness Notice] An anomaly was detected: files in the working directory changed during the reply, or the assistant did not finish normally. Changes may come from you, another program, or the assistant exceeding read-only rules. Please verify directory changes and answer completeness.',

  // desktop-mcp.mjs
  '桌面服务未运行，请从桌面版 Pharness 启动': 'Desktop service is not running. Please launch from the Pharness desktop app.',
  '缺少对话编号，请从 Pharness 对话中启动助手': 'Missing conversation ID. Please launch the assistant from a Pharness chat.',
  '等待桌面服务超时': 'Timed out waiting for the desktop service.',
  '桌面服务返回了无效内容': 'Desktop service returned invalid content.',
  '未知工具': 'Unknown tool.',
  '不支持的方法': 'Unsupported method.',
  '无法解析请求': 'Unable to parse request.',
  '请求格式无效': 'Invalid request format.',
  '内部错误': 'Internal error.',

  // desktop.mjs
  '已停止桌面操控，请在 Pharness 中恢复。': 'Desktop control is stopped. Resume it in Pharness.',
  '用户未确认该桌面操作，已取消。': 'Desktop action was not confirmed and has been cancelled.',
  '没有可操作的目标窗口，请先给出 windowId 或调用 focus_window': 'No target window selected. Provide a windowId or call focus_window first.',
  '占位符过多': 'Too many placeholders.',
  '参数无效': 'Invalid arguments.',
  '当前平台桌面适配不可用': 'Desktop adapter is unavailable on this platform.',
  '桌面适配不可用': 'Desktop adapter is unavailable.',
  '窗口不存在或已关闭，请重新列出窗口': 'Window does not exist or is closed. Please list windows again.',
  '点击控件': 'Click control',
  '在目标窗口输入文字': 'Type text in target window',
  '无法定位敏感区域，截图未发送给助手': 'Could not locate sensitive regions; screenshot was not sent to the assistant.',
  '截图格式无法脱敏，未发送给助手': 'Screenshot format cannot be redacted; image was not sent to the assistant.',
  '截图失败，没有得到图像': 'Screenshot failed; no image was captured.',
  '原图发送，包含全部画面内容': 'Original image sent, containing the full screen content.',
  '桌面操控已关闭，请在 Pharness 的权限设置中开启。': 'Desktop control is turned off. Enable it in Pharness Permissions.',
  '当前对话尚未授权桌面访问，请在 Pharness 中允许。': 'This conversation is not authorized for desktop access. Allow it in Pharness.',
  '当前对话只有只读权限，不能执行桌面操作。': 'This conversation has read-only desktop access and cannot perform control actions.',
  '桌面服务已关闭': 'Desktop service is closed.',
  '未知桌面操作': 'Unknown desktop operation.',
  '不能操作 Pharness 自己的窗口，请由用户本人处理。': 'Cannot operate Pharness windows directly. Please handle it yourself.',
  '密码框不允许自动输入。': 'Automatic input into password fields is not allowed.',
  '该操作被本地安全策略拦截，如需执行请在 Pharness 的桌面设置中调整风险处理方式。':
    'This action was blocked by local safety policy. Adjust risk handling in Pharness Desktop Control settings to allow it.',
  '密码框不允许自动输入，已阻止。': 'Automatic input into password fields is not allowed and was blocked.',
  '当前无法操作系统安全桌面。': 'Cannot operate on the secure system desktop.',
  '桌面操作失败。': 'Desktop operation failed.',
  '待确认操作已失效': 'The pending confirmation has expired.',
  '截图编号无效': 'Invalid screenshot ID.',
  '截图不存在或已清理': 'Screenshot does not exist or has been cleaned up.',
  '截图文件已损坏': 'Screenshot file is corrupted.',
  '地址不存在': 'Endpoint not found.',
  '只接受 POST 请求': 'Only POST requests are accepted.',
  '桌面服务校验失败': 'Desktop service authentication failed.',
  '请求过大': 'Request is too large.',
  '桌面操作失败': 'Desktop operation failed.',

  // desktop/linux.mjs
  '界面可能已变化，目标控件与读取界面树时不一致，请重新读取界面树后再操作':
    'The UI may have changed; the target control no longer matches the UI tree. Read the UI tree again before retrying.',
  'AT-SPI 中有多个可能对应的窗口，无法确定目标窗口，已取消操作':
    'AT-SPI reports multiple candidate windows; the target window is ambiguous and the action was cancelled.',
  '目标是文本输入框，点击它可能触发提交；请直接按控件编号输入文字':
    'The target is a text input; clicking it may submit. Use the control ref to type text directly.',
  '目标元素的 AT-SPI 动作执行失败': 'The AT-SPI action failed on the target element.',
  '坐标处是文本输入框，后台点击无法在不切换前台的情况下聚焦它；请按控件编号直接输入文字':
    'The point is on a text input; background clicking cannot focus it without switching to the foreground. Use the control ref to type text directly.',
  '坐标处控件的 AT-SPI 动作执行失败': 'The AT-SPI action failed on the control at these coordinates.',
  '滚动条拒绝了 AT-SPI 数值修改': 'The scroll bar rejected the AT-SPI value change.',
  'AT-SPI 无法确定目标窗口': 'AT-SPI could not determine the target window.',
  '坐标处没有可在后台触发的控件，未执行点击；请读取界面树后按控件编号操作':
    'No control that can be triggered in the background exists at these coordinates; no click was sent. Read the UI tree and use a control ref.',
  'AT-SPI 坐标点击失败': 'AT-SPI click at coordinates failed.',
  '无法通过辅助功能接口核对坐标处的控件，界面可能已变化，请重新读取界面树后再点击':
    'Could not verify the control at these coordinates through the accessibility interface. The UI may have changed; read the UI tree again before clicking.',
  'AT-SPI 滚动失败': 'AT-SPI scrolling failed.',

  // desktop/win.ps1
  '无法确认坐标处的控件，已取消点击；请重新读取界面树或改用控件编号':
    'Could not verify the control at these coordinates; the click was cancelled. Read the UI tree again or use a control ref.',
  '坐标处的控件未经确认，界面可能已变化，请重新读取界面树后再点击':
    'The control at these coordinates was not confirmed; the UI may have changed. Read the UI tree again before clicking.',
  '坐标处的控件与界面树不一致，界面可能已变化，请重新读取界面树后再点击':
    'The control at these coordinates does not match the UI tree; the UI may have changed. Read the UI tree again before clicking.',

  // gateway.mjs
  '请输入完整的 API 基础地址': 'Please enter a complete API base URL.',
  '请使用 HTTPS 或本机回环地址': 'Please use HTTPS or a localhost loopback URL.',
  '请将凭据单独放在密钥栏': 'Please enter credentials in the API Key field instead of the URL.',
  '模型服务响应超时，已保留本地列表。': 'Model service timed out. Your local list has been kept.',
  '无法连接模型服务，请检查网络或地址；已保留本地列表。': 'Could not connect to the model service. Check your network or URL; local list kept.',
  '模型服务返回了无法解析的内容': 'Model service returned unparseable content.',
  '请选择模型连接': 'Please select a model connection.',
  'API Key 格式不正确': 'Invalid API Key format.',
  '未发现可用的文本模型，请确认接口兼容 /models；已保存的列表未改动':
    'No usable text models found. Verify the endpoint supports /models; saved list unchanged.',
  '服务没有返回文本模型，已保留本地列表。': 'The service returned no text models. Your local list has been kept.',
  '连接已变更，请重新刷新。': 'Connection has changed. Please refresh again.',
  '模型不存在': 'Model does not exist.',
  '模型连接凭据已过期，请在「模型路由」重新导入 Key。': 'Model connection credentials expired. Please re-import the key in Model Routing.',
  '请先在「模型路由」连接模型服务。': 'Please connect a model service in Model Routing first.',
  '没有合适的文本模型': 'No suitable text model is available.',
  '模型没有返回文本': 'Model returned no text.',
  '系统提示词必须是非空字符串，且不超过 80000 字': 'System prompt must be a non-empty string of at most 80000 characters.',
  '消息列表必须是非空数组，且不超过 20 条': 'Messages must be a non-empty array of at most 20 items.',
  '消息格式不正确：role 只能是 user 或 assistant，content 为非空字符串':
    'Invalid message format: role must be user or assistant with non-empty string content.',
  '消息总长度超过 120000 字，请缩短后再试': 'Total message length exceeds 120000 characters. Please shorten and try again.',

  // knowledge.mjs
  '请填写必填内容': 'Please fill in the required field.',
  '分类必须是单个有效的文件夹名称': 'Category must be a single valid folder name.',
  '图片最多为 5 MB': 'Image must be 5 MB or smaller.',
  '请提供 PNG、JPEG 或 WebP 图片': 'Please provide a PNG, JPEG, or WebP image.',
  '图片的文件头或编码与声明格式不符': 'Image header or encoding does not match the declared format.',
  '笔记目录不能是符号链接或重定向目录': 'Notes directory cannot be a symlink or redirected folder.',
  '请选择已有的本机绝对路径': 'Please select an existing local absolute path.',
  'Vault 目录不存在或无法访问': 'Vault directory does not exist or is not accessible.',
  '请先绑定 Obsidian Vault': 'Please bind an Obsidian Vault first.',
  'Vault 目录已变更，请重新绑定': 'Vault directory has changed. Please rebind it.',
  '笔记目录已变更，请重试': 'Notes directory changed during write. Please try again.',
  '无效的知识条目': 'Invalid knowledge entry.',
  '知识条目不存在': 'Knowledge entry does not exist.',
  '默认笔记目录不可用，请在知识库页面手动选择已有目录。':
    'Default notes directory is unavailable. Please select an existing folder on the Knowledge page.',
  '请先输入原文或添加图片': 'Please enter text or attach an image first.',
  '已发布的笔记不可修改': 'Published notes cannot be modified.',
  '未知知识库操作': 'Unknown knowledge operation.',
  '请填写出处、核验依据，并明确确认已核验': 'Please provide a source, verification evidence, and check the confirmation box.',
  '笔记写入失败，请检查目录权限、可用空间和文件名': 'Failed to write note. Check folder permissions, free disk space, and filename.',

  // learning.mjs
  '已发布笔记不可修改': 'Published notes cannot be modified.',
  '请提供识别文字，或明确同意发送图片': 'Please provide extracted text or allow sending the original image.',
  '无法识别建议，请换助手或手动整理': 'Could not parse the suggestion. Try another assistant or organize manually.',
  '此条目正在整理中': 'This entry is already being organized.',
  '请先查看其他整理任务的结果': 'Please review the results of other active organization tasks first.',
  '整理未完成，请检查助手登录状态、图片权限或手动编辑。':
    'Organization did not finish. Check assistant login status, image permissions, or edit manually.',
  '任务不存在或已过期': 'Task does not exist or has expired.',

  // memory.mjs
  '请指定本机共享记忆目录': 'Please specify a local shared memory directory.',
  '不支持链接目录': 'Symlink directories are not supported.',
  '共享记忆不支持链接文件': 'Linked files are not supported in shared memory.',
  '请选择记忆库': 'Please select a memory folder.',
  '无法访问有效的 AgentsMemory 目录': 'Cannot access a valid AgentsMemory directory.',
  '默认记忆目录不可用，请在共享记忆页面手动选择已有目录。':
    'Default memory directory is unavailable. Please select an existing folder on the Shared Memory page.',
  '尚未连接共享记忆目录': 'Shared memory folder is not connected yet.',
  '记忆文件名不合法': 'Invalid memory file name.',
  '只能访问共享记忆的约定目录': 'Only the agreed shared memory folders can be accessed.',
  '只能修改用户记忆和活跃任务文件': 'Only user memory and active task files can be modified.',
  '共享记忆文件不存在': 'Shared memory file does not exist.',
  '记忆文件超过 2 MB 限制': 'Memory file exceeds the 2 MB limit.',
  '共享记忆不能保存密钥、密码或验证码': 'Shared memory cannot store keys, passwords, or verification codes.',
  '记忆内容不能为空或超过 200000 字': 'Memory content cannot be empty or exceed 200000 characters.',
  '共享记忆文件写入失败，请检查目录权限和可用空间':
    'Failed to write the shared memory file. Check folder permissions and free disk space.',
  '共享记忆文件删除失败，请检查目录权限':
    'Failed to delete the shared memory file. Check folder permissions.',

  // prompt-optimizer.mjs
  '模型没有返回内容': 'Model returned no content.',
  '输出中没有可解析的 JSON 对象': 'No parseable JSON object found in model output.',
  '当前不能再请求搜索，请直接输出最终结果': 'No further searches are allowed. Please output the final result.',
  'text 必须是字符串': 'text must be a string.',
  'queries 需要 1–3 条搜索词': 'queries must contain 1 to 3 search terms.',
  '每条搜索词必须是非空字符串，且不超过 200 字': 'Each search query must be a non-empty string of at most 200 characters.',
  'rewrite 需要非空 text': 'rewrite requires non-empty text.',
  'conditional 缺少 text 时必须给出非空 missing': 'conditional requires a non-empty missing list when text is empty.',
  '当前模式不允许 clarify，请改用 keep/rewrite/conditional': 'clarify is not allowed in this mode; use keep, rewrite, or conditional.',
  'clarify 需要非空 questions': 'clarify requires non-empty questions.',
  '请先输入需要优化的提示词': 'Please enter a prompt to optimize first.',
  '提示词过长，最多 20000 字': 'Prompt is too long (maximum 20000 characters).',
  '背景上下文必须是字符串': 'Context must be a string.',
  '背景上下文过长，最多 20000 字': 'Context is too long (maximum 20000 characters).',
  '澄清答案必须是字符串或字符串数组': 'Clarification answers must be a string or an array of strings.',
  '澄清答案最多 20 项': 'At most 20 clarification answers are allowed.',
  '澄清答案必须是字符串': 'Each clarification answer must be a string.',
  '每条澄清答案最多 2000 字': 'Each clarification answer can be at most 2000 characters.',
  '模式只能是 one_click 或 clarify': 'Mode must be one_click or clarify.',
  '缺少模型调用依赖，无法优化提示词': 'Model call handler is missing; cannot optimize prompt.',
  '优化过程超出模型调用次数限制，请重试。': 'Optimization exceeded the model call limit. Please try again.',
  '模型返回的优化结果格式不正确，请重试。': 'Model returned an invalid optimization format. Please try again.',

  // router.mjs
  '无可用模型': 'No available models',

  // server.mjs
  '调用本机助手请使用桌面版': 'Please use the desktop app to run local assistants.',

  // service.mjs
  '无法启动系统目录选择器，请直接粘贴完整路径': 'Could not open the system folder picker. Please paste the full path directly.',
  '助手没有访问所需文件的权限。': 'The assistant does not have permission to access the required files.',
  '助手身份验证失败，请检查登录状态或密钥。': 'Assistant authentication failed. Check login status or credentials.',
  '等待助手回复超时。': 'Timed out waiting for the assistant reply.',
  '无法连接助手服务，请检查网络。': 'Could not connect to the assistant service. Check your network.',
  '未找到指定助手，请重新扫描。': 'Assistant not found. Please scan again.',
  '助手未返回有效结果，请检查本机助手状态。': 'Assistant returned no valid result. Check the local assistant status.',
  '自动路由目前只处理文字': 'Auto Routing currently supports text only.',
  '对话已切换': 'Conversation changed.',
  '会话已变更': 'Session changed.',
  '自动路由': 'Auto Routing',
  '需要先允许助手访问此目录，或拒绝后在隔离目录运行。':
    'Please allow the assistant to access this folder first, or deny to run in an isolated folder.',
  '助手消息保存失败，请检查本地数据库。': 'Failed to save assistant message. Check the local database.',
  '未知命令': 'Unknown command.',
  '找不到指定的文件或目录': 'Specified file or folder was not found.',
  '请选择有效的文件夹': 'Please select a valid folder.',
  '没有访问所需文件的权限': 'Permission denied for the required file or folder.',
  '地址格式不正确': 'Invalid URL format.',
  '本地数据库操作失败，请重试': 'Local database operation failed. Please try again.',
  '等待服务响应超时，请重试': 'Timed out waiting for service response. Please try again.',
  '对话不存在或已切换': 'The conversation no longer exists or has changed.',
  '当前对话没有可压缩的消息': 'There are no messages to summarize in this conversation.',
  '摘要生成失败，请稍后重试': 'Could not generate a summary. Please try again later.',
  '操作未完成，请重试': 'Operation failed. Please try again.',
  '无法连接服务，请检查地址和网络': 'Could not connect to the service. Check the URL and network.',

  // store.mjs
  '上下文预算需为 100 至 200000 的整数': 'Context budget must be an integer between 100 and 200000.',
  '上下文消息条数需为 1 至 50 的整数': 'Context message count must be an integer between 1 and 50.',
  '摘要内容不能为空': 'Summary cannot be empty.',
  '摘要来源对话无效': 'Invalid summary source conversation.',
  '请输入绝对目录路径': 'Please enter an absolute folder path.',
  '请选择文件夹': 'Please select a folder.',
  '数据库版本过高，请升级 Pharness': 'Database version is too new. Please upgrade Pharness.',
  '项目不存在': 'Project does not exist.',
  '当前对话不存在': 'Conversation does not exist.',
  '当前项目没有此对话': 'This conversation does not belong to the current project.',
  '上次调用已中断，未自动重发。': 'The previous request was interrupted and was not automatically retried.',
  '请先恢复已归档的对话': 'Please restore the archived conversation first.',
  '请选择项目文件夹': 'Please choose a project folder.',
  '当前对话不在项目中': 'This conversation is not in a project.',
  'Bot 对话不能转为项目对话': 'Bot conversations cannot be moved into a project.',
  'Bot 对话不能转为普通对话': 'Bot conversations cannot be turned into regular conversations.',
  '请选择本机助手': 'Please select a local assistant.',
  '这个对话已有助手正在回复，请稍候': 'An assistant is already replying in this conversation. Please wait.',
  '桌面操控设置无效': 'Invalid desktop control settings.',
  '桌面授权级别无效': 'Invalid desktop authorization level.',
  '桌面审计记录无效': 'Invalid desktop audit entry.',
  '字段名只能包含文字、数字、下划线和短横线，最多 40 字':
    'Field name may only contain letters, digits, underscores, and hyphens (max 40 characters).',
  '字段值不能超过 2000 字': 'Field value cannot exceed 2000 characters.',
  '全局权限需为 full、ask 或 none': 'Global permission must be full, ask, or none.',
  '请选择支持的语言': 'Please select a supported language.',
  '该目录已绑定其他项目，请选择其他目录': 'This folder is already linked to another project. Choose a different folder.',
  '项目权限需为 inherit、full、ask 或 none': 'Project permission must be inherit, full, ask, or none.',
  '任务不存在': 'Task does not exist.',
  '分支起点不存在': 'Branch starting message does not exist.',
  '项目对话使用项目目录，不能单独设置': 'Project conversations use the project folder and cannot set a separate working directory.',
  '当前对话无需目录授权': 'This conversation does not require folder authorization.',
  '请选择允许或拒绝': 'Please choose allow or deny.',
  '目录已变更，请重新确认': 'The folder has changed. Please confirm again.',
  '消息长度超过限制': 'Message length exceeds the limit.',
  '质量需在 0 到 1 之间': 'Quality must be between 0 and 1.',
  '成本需在 0 到 1 之间': 'Cost must be between 0 and 1.',
  '模型名需为 1 至 200 个字符': 'Model name must be 1 to 200 characters.',
  '模型连接不存在': 'Model connection does not exist.',
  '该连接已有同名模型': 'A model with this name already exists on this connection.',
  '密钥存储超时': 'Key storage timed out.',
  '密钥存储命令失败': 'Key storage command failed.',
  '密钥包含换行': 'Key must not contain line breaks.',
  '密钥不存在': 'Key does not exist.',
  '无效的密钥引用': 'Invalid key reference.',
  '无法识别保存的密钥格式': 'Unrecognized saved key format.',

  // websearch.mjs
  '搜索词不能为空': 'Search query cannot be empty.',
  '搜索超时，请稍后重试': 'Search timed out. Please try again later.',
  '无法连接搜索服务，请检查网络': 'Could not connect to the search service. Check your network.',
  '搜索服务暂时不可用，请稍后重试': 'Search service is temporarily unavailable. Please try again later.',
  '搜索服务返回了无法读取的内容': 'Search service returned unreadable content.',

  // desktop/darwin.mjs & desktop/mac.js
  '按键名必须是字符串': 'Key name must be a string.',
  '按键名不能为空': 'Key name cannot be empty.',
  '修饰键必须是数组': 'Modifiers must be an array.',
  '修饰键必须为字符串': 'Each modifier must be a string.',
  '截图文件不是有效的 PNG 图像': 'Screenshot file is not a valid PNG image.',
  '截图文件缺少有效的 PNG IHDR 头': 'Screenshot file is missing a valid PNG IHDR header.',
  '截图尺寸无效': 'Invalid screenshot dimensions.',
  '缺少有效的窗口 ID': 'Missing a valid window ID.',
  '窗口 ID 必须为正整数': 'Window ID must be a positive integer.',
  '窗口 ID 格式无效': 'Invalid window ID format.',
  '窗口 ID 超出范围': 'Window ID is out of range.',
  '窗口 ID 类型无效': 'Invalid window ID type.',
  '元素 ref 必须为非负整数': 'Element ref must be a non-negative integer.',
  '元素 ref 格式无效': 'Invalid element ref format.',
  '元素 ref 类型无效': 'Invalid element ref type.',
  'macOS 桌面操作超时': 'macOS desktop operation timed out.',
  '缺少 macOS 桌面权限，请在 系统设置 → 隐私与安全性 → 辅助功能 / 屏幕录制 中允许 Pharness（或运行 osascript 的终端）':
    'Missing macOS desktop permissions. Allow Pharness (or the terminal running osascript) in System Settings > Privacy & Security > Accessibility / Screen Recording.',
  '找不到系统命令 osascript，无法执行 macOS 桌面操控': 'System command osascript not found; cannot run macOS desktop control.',
  'macOS 桌面脚本执行失败': 'macOS desktop script failed.',
  'macOS 桌面脚本返回了无法解析的结果': 'macOS desktop script returned an unparseable result.',
  'macOS 桌面操作失败': 'macOS desktop operation failed.',
  '缺少 osascript 命令，无法访问 macOS 桌面接口': 'Missing osascript command; cannot access macOS desktop APIs.',
  '无法检测 macOS 桌面权限状态': 'Unable to check macOS desktop permission status.',
  '缺少辅助功能权限：请在 系统设置 → 隐私与安全性 → 辅助功能 中允许 Pharness（或运行 osascript 的终端）':
    'Missing Accessibility permission: allow Pharness (or the terminal running osascript) in System Settings > Privacy & Security > Accessibility.',
  '缺少屏幕录制权限：请在 系统设置 → 隐私与安全性 → 屏幕录制 中允许 Pharness（或运行 osascript 的终端）':
    'Missing Screen Recording permission: allow Pharness (or the terminal running osascript) in System Settings > Privacy & Security > Screen Recording.',
  '缺少 screencapture 命令，无法截取窗口画面': 'Missing screencapture command; cannot capture window screenshots.',
  '当前处于锁屏或安全桌面状态，无法执行操作': 'Screen is locked or on a secure desktop; operation cannot run.',
  '当前 macOS JXA 环境不支持进程级后台事件（CGEventPostToPid），仅支持辅助功能元素动作与属性写入':
    'Current macOS JXA environment does not support per-process background events (CGEventPostToPid); only Accessibility actions and attributes are supported.',
  '当前 macOS 环境不支持进程级后台滚轮事件（CGEventCreateScrollWheelEvent2），滚动操作将返回 unsupported':
    'Current macOS environment does not support per-process background scroll events (CGEventCreateScrollWheelEvent2); scroll will return unsupported.',
  '找不到系统命令 screencapture，无法截图': 'System command screencapture not found; cannot take screenshot.',
  '缺少屏幕录制权限，请在 系统设置 → 隐私与安全性 → 屏幕录制 中允许 Pharness（或运行 osascript 的终端）':
    'Missing Screen Recording permission. Allow Pharness (or the terminal running osascript) in System Settings > Privacy & Security > Screen Recording.',
  'macOS 窗口截图失败，请检查屏幕录制权限': 'macOS window screenshot failed. Check Screen Recording permission.',
  '输入文本必须为 1..10000 字的非空字符串': 'Input text must be a non-empty string of 1 to 10000 characters.',
  '滚动方向必须是 up / down / left / right': 'Scroll direction must be up, down, left, or right.',
  '滚动坐标 x 与 y 必须同时提供或同时省略': 'Scroll coordinates x and y must both be provided or both omitted.',
  '当前无法操作系统安全桌面（屏幕已锁定）': 'Cannot operate on the secure system desktop (screen is locked).',
  '缺少辅助功能权限，请在 系统设置 → 隐私与安全性 → 辅助功能 中允许 Pharness（或运行 osascript 的终端）':
    'Missing Accessibility permission. Allow Pharness (or the terminal running osascript) in System Settings > Privacy & Security > Accessibility.',
  '无法加载 macOS CoreGraphics 框架': 'Failed to load macOS CoreGraphics framework.',
  '无法访问目标应用进程，请检查辅助功能权限': 'Cannot access target application process. Check Accessibility permission.',
  '找不到目标窗口对应的应用进程': 'Could not find the application process for the target window.',
  '无法读取应用窗口列表，请检查辅助功能权限': 'Could not read application window list. Check Accessibility permission.',
  '目标应用当前没有可访问的窗口': 'Target application has no accessible windows.',
  '当前 macOS 环境不支持进程级后台鼠标事件': 'Current macOS environment does not support per-process background mouse events.',
  '无法创建进程级后台鼠标事件': 'Failed to create per-process background mouse event.',
  '向目标进程发送后台鼠标点击事件失败': 'Failed to send background mouse click event to target process.',
  '目标元素不支持辅助功能点击且缺少有效坐标': 'Target element does not support Accessibility click and lacks valid coordinates.',
  '当前 macOS 环境不支持进程级后台键盘事件': 'Current macOS environment does not support per-process background keyboard events.',
  '无法创建进程级后台键盘事件': 'Failed to create per-process background keyboard event.',
  '向目标进程发送后台键盘事件失败': 'Failed to send background keyboard event to target process.',
  '无法加载 Foundation 框架以编码 Unicode 文本': 'Failed to load Foundation framework to encode Unicode text.',
  '当前 macOS JXA 环境不支持后台 Unicode 键盘事件，请改用带元素 ref 的输入':
    'Current macOS JXA environment does not support background Unicode key events. Use element ref input instead.',
  '无法编码目标文本为 UTF-16': 'Failed to encode target text as UTF-16.',
  '无法创建后台 Unicode 键盘事件': 'Failed to create background Unicode keyboard event.',
  '目标窗口不支持后台 Unicode 键盘事件注入，请改用带元素 ref 的输入':
    'Target window does not support background Unicode key injection. Use element ref input instead.',
  '禁止向密码框输入内容': 'Input into password fields is blocked.',
  '目标元素不支持通过辅助功能直接写入文本': 'Target element does not support direct text writing via Accessibility.',
  '目标窗口当前焦点位于密码框，已阻止输入': 'Target window focus is in a password field; input blocked.',
  '目标窗口当前焦点位于密码框，已阻止按键输入': 'Target window focus is in a password field; key input blocked.',
  '当前 macOS 环境不支持进程级后台滚轮事件': 'Current macOS environment does not support per-process background scroll events.',
  '无效的滚动方向': 'Invalid scroll direction.',
  '无法创建进程级后台滚轮事件': 'Failed to create per-process background scroll event.',
  '向目标进程发送后台滚轮事件失败': 'Failed to send background scroll event to target process.',
  '请求参数无效': 'Invalid request parameters.',
  '不支持的操作类型': 'Unsupported operation type.',
  '请求 JSON 格式无效': 'Invalid request JSON format.',
  '缺少辅助功能或自动化权限，请在 系统设置 → 隐私与安全性 中允许 Pharness':
    'Missing Accessibility or Automation permission. Allow Pharness in System Settings > Privacy & Security.',
  'macOS 桌面操作执行失败': 'macOS desktop operation failed.',

  // desktop/linux.mjs
  'Wayland AT-SPI 未找到活动窗口': 'Wayland AT-SPI could not find an active window.',
  '找不到指定的辅助功能元素': 'Could not find the specified accessibility element.',
  '目标元素不支持 AT-SPI 动作触发': 'Target element does not support AT-SPI action invocation.',
  '未找到可通过 AT-SPI 写入文本的焦点元素': 'No focused element writable via AT-SPI was found.',
  '目标元素不支持 AT-SPI 文本写入': 'Target element does not support AT-SPI text input.',
  'AT-SPI 未找到匹配窗口': 'AT-SPI could not find a matching window.',
  '找不到指定的界面元素，界面可能已变化，请重新获取界面树':
    'Could not find the specified UI element. The UI may have changed; please read the UI tree again.',
  '目标元素不支持 AT-SPI 点击且无有效坐标': 'Target element does not support AT-SPI click and has no valid coordinates.',
  '目标元素不支持 AT-SPI 后台文本写入': 'Target element does not support background AT-SPI text input.',
  '不支持的 AT-SPI 操作': 'Unsupported AT-SPI operation.',
  'AT-SPI 执行失败': 'AT-SPI execution failed.',
  '无法加载 libX11，无法执行后台 XSendEvent 输入': 'Failed to load libX11; cannot perform background XSendEvent input.',
  '无法连接到 X11 Display': 'Failed to connect to the X11 Display.',
  '找不到指定窗口，窗口可能已关闭': 'Could not find the specified window; it may have been closed.',
  'XSendEvent 发送按下事件失败': 'XSendEvent failed to send press event.',
  'XSendEvent 发送释放事件失败': 'XSendEvent failed to send release event.',
  '目标窗口拒绝了后台 XSendEvent 输入': 'Target window rejected background XSendEvent input.',
  'XSendEvent 执行失败': 'XSendEvent execution failed.',
  'Linux 桌面操作超时': 'Linux desktop operation timed out.',
  '缺少 Linux 桌面访问权限（请检查 DISPLAY 会话权限）': 'Missing Linux desktop access permission (check DISPLAY session permissions).',
  'AT-SPI 界面树访问失败': 'Failed to access AT-SPI UI tree.',
  'XSendEvent 后台事件发送失败': 'Failed to send background XSendEvent.',
  '后台 XSendEvent 输入失败': 'Background XSendEvent input failed.',
  '未检测到图形会话（DISPLAY / WAYLAND_DISPLAY）': 'No graphical session detected (DISPLAY / WAYLAND_DISPLAY).',
  'Wayland 会话缺少截图工具，请安装 grim 或 gnome-screenshot（或改用 X11 会话）':
    'Wayland session is missing a screenshot tool. Install grim or gnome-screenshot (or switch to X11).',
  'Wayland 会话下 grim 默认截取全屏画面': 'Under Wayland, grim captures the full screen by default.',
  'Wayland 下仅支持辅助功能接口（AT-SPI）的应用级操作，不支持窗口枚举、界面树、聚焦、全局按键与滚动；X11 会话能力更完整':
    'Wayland only supports app-level AT-SPI actions (no window listing, UI tree, focus, global keys, or scroll). Use X11 for full support.',
  '未安装 python3-gi/AT-SPI，Wayland 下无可用的应用级后台操作能力':
    'python3-gi/AT-SPI is not installed; no app-level background control is available under Wayland.',
  '缺少 wmctrl 与 xdotool，无法枚举窗口': 'Missing wmctrl and xdotool; cannot list windows.',
  '未安装 wmctrl，将回退使用 xdotool 枚举窗口（速度较慢）': 'wmctrl is not installed; falling back to xdotool to list windows (slower).',
  '缺少 xdotool，后台定向按键与非 AT-SPI 文本输入不可用':
    'Missing xdotool; targeted background key presses and non-AT-SPI text input are unavailable.',
  '缺少 python3，X11 后台坐标点击与滚轮事件（XSendEvent）不可用':
    'Missing python3; X11 background coordinate clicks and scroll events (XSendEvent) are unavailable.',
  '缺少截图工具，请安装 ImageMagick (import)、scrot 或 gnome-screenshot':
    'Missing screenshot tool. Install ImageMagick (import), scrot, or gnome-screenshot.',
  '未安装 ImageMagick import，截图将回退使用 gnome-screenshot 或 scrot（无法直接按后台窗口 ID 抓图）':
    'ImageMagick import is not installed; falling back to gnome-screenshot or scrot (cannot capture by background window ID).',
  '未安装 python3-gi/AT-SPI，界面树仅窗口级，且无法自动检测目标窗口焦点是否为密码框':
    'python3-gi/AT-SPI is not installed; UI tree is window-level only and password field focus cannot be auto-detected.',
  '读取活动窗口失败': 'Failed to read active window.',
  'wmctrl 枚举窗口失败': 'wmctrl failed to list windows.',
  '缺少 wmctrl 或 xdotool，无法枚举 X11 窗口': 'Missing wmctrl or xdotool; cannot list X11 windows.',
  'xdotool 枚举窗口失败': 'xdotool failed to list windows.',
  '读取窗口标题失败': 'Failed to read window title.',
  '读取窗口进程失败': 'Failed to read window process.',
  '读取窗口几何失败': 'Failed to read window geometry.',
  '未检测到图形会话（DISPLAY）': 'No graphical session detected (DISPLAY).',
  'Wayland 下不支持窗口枚举；仅支持辅助功能接口的应用级操作，或改用 X11 会话':
    'Window listing is not supported on Wayland; only AT-SPI app-level actions are supported, or switch to X11.',
  'Wayland 下不支持按窗口读取界面树；仅支持辅助功能接口的应用级操作，或改用 X11 会话':
    'Per-window UI tree reading is not supported on Wayland; only AT-SPI app-level actions are supported, or switch to X11.',
  'grim 截图失败': 'grim screenshot failed.',
  'gnome-screenshot 截图失败': 'gnome-screenshot failed.',
  'ImageMagick import 窗口截图失败': 'ImageMagick import window screenshot failed.',
  'gnome-screenshot 窗口截图失败': 'gnome-screenshot window capture failed.',
  'scrot 截图失败': 'scrot screenshot failed.',
  'Wayland 下不支持窗口定向；仅支持辅助功能接口的应用级操作，或改用 X11 会话':
    'Window targeting is not supported on Wayland; only AT-SPI app-level actions are supported, or switch to X11.',
  'Wayland 下未安装 python3-gi/AT-SPI，无法执行应用级点击，或改用 X11 会话':
    'python3-gi/AT-SPI is not installed on Wayland; cannot perform app-level click. Install it or switch to X11.',
  'Wayland 下不支持坐标点击；仅支持辅助功能接口的应用级操作，或改用 X11 会话':
    'Coordinate clicking is not supported on Wayland; only AT-SPI app-level actions are supported, or switch to X11.',
  'Wayland AT-SPI 点击失败': 'Wayland AT-SPI click failed.',
  '未安装 python3-gi/AT-SPI，无法按元素 ref 点击，请改用带窗口 ID 的坐标点击':
    'python3-gi/AT-SPI is not installed; cannot click by element ref. Use coordinate click with window ID instead.',
  'AT-SPI 点击失败': 'AT-SPI click failed.',
  '缺少 python3，无法通过 XSendEvent 发送后台点击事件': 'Missing python3; cannot send background click via XSendEvent.',
  '目标元素不支持后台点击操作': 'Target element does not support background click.',
  '缺少 python3，无法通过 XSendEvent 执行 X11 后台坐标点击': 'Missing python3; cannot perform X11 background coordinate click via XSendEvent.',
  'Wayland 下未安装 python3-gi/AT-SPI，无法执行应用级文本输入，或改用 X11 会话':
    'python3-gi/AT-SPI is not installed on Wayland; cannot perform app-level text input. Install it or switch to X11.',
  'Wayland AT-SPI 文本输入失败': 'Wayland AT-SPI text input failed.',
  '未安装 python3-gi/AT-SPI，无法按元素 ref 输入': 'python3-gi/AT-SPI is not installed; cannot type by element ref.',
  'AT-SPI 文本输入失败': 'AT-SPI text input failed.',
  '缺少 xdotool，无法执行后台定向文本输入': 'Missing xdotool; cannot perform targeted background text input.',
  'xdotool 后台定向输入文字失败': 'xdotool targeted background text input failed.',
  'Wayland 下不支持全局按键；仅支持辅助功能接口的应用级操作，或改用 X11 会话':
    'Global key presses are not supported on Wayland; only AT-SPI app-level actions are supported, or switch to X11.',
  '缺少 xdotool，无法执行后台定向按键': 'Missing xdotool; cannot send targeted background keys.',
  'xdotool 后台定向发送快捷键失败': 'xdotool targeted background shortcut failed.',
  'Wayland 下不支持全局滚动；仅支持辅助功能接口的应用级操作，或改用 X11 会话':
    'Global scrolling is not supported on Wayland; only AT-SPI app-level actions are supported, or switch to X11.',
  '缺少 python3，无法通过 XSendEvent 执行 X11 后台滚动操作': 'Missing python3; cannot perform X11 background scroll via XSendEvent.',

  // desktop/png.mjs
  '截图格式不支持': 'Unsupported screenshot format.',

  // desktop/win.mjs & desktop/win.ps1
  '桌面操作已中断': 'Desktop operation was interrupted.',
  '桌面操作超时，请重试': 'Desktop operation timed out. Please try again.',
  '未找到 Windows PowerShell': 'Windows PowerShell was not found.',
  '桌面操作没有返回结果': 'Desktop operation returned no result.',
  '当前无法操作系统安全桌面': 'Cannot operate on the secure system desktop.',
  '窗口已关闭，请重新列出窗口': 'Window is closed. Please list windows again.',
  '窗口已最小化，无法截图，请由用户还原窗口': 'Window is minimized and cannot be captured. Please restore the window first.',
  '窗口尺寸异常，无法截图': 'Invalid window dimensions; cannot take screenshot.',
  '该窗口不支持后台截图': 'This window does not support background screenshots.',
  '该窗口不支持后台虚拟输入，请改用界面树中的控件编号':
    'This window does not support background virtual input. Use a control ref from the UI tree instead.',
  '控件当前不可用': 'Control is currently disabled.',
  '系统拒绝了后台输入，目标程序可能以管理员身份运行':
    'The system rejected background input; the target app may be running as administrator.',
  '目标窗口没有响应': 'Target window is not responding.',
  '窗口已最小化，不能按坐标操作，请改用控件编号':
    'Window is minimized and cannot be operated by coordinates. Use a control ref instead.',
  '坐标不在目标窗口内': 'Coordinates are outside the target window.',
  '标题栏与边框不支持后台点击': 'Title bar and window frame do not support background clicks.',
  '控件为只读，无法输入': 'Control is read-only and cannot accept input.',
  '窗口已最小化，无法滚动': 'Window is minimized and cannot be scrolled.',
  '目标窗口没有输入位置，请用控件编号指定输入框，或先点击输入框':
    'Target window has no input focus. Specify an input box by control ref or click it first.',
  '不支持的按键': 'Unsupported key.',
  'Win 组合键由系统处理，不能在后台发送': 'Win key combinations are handled by the system and cannot be sent in the background.',
  '不支持的修饰键': 'Unsupported modifier key.',
  '用户正在使用该窗口，暂不发送组合键': 'You are currently using this window; shortcut keys were not sent.',
  '该窗口不支持后台组合键': 'This window does not support background key combinations.',
  '界面已变化，请重新读取界面树': 'The UI has changed. Please read the UI tree again.',
  '控件当前不可见，无法点击': 'Control is not visible and cannot be clicked.',
  '密码框不允许自动输入': 'Automatic input into password fields is not allowed.',
  '无法确认当前输入位置，已取消输入': 'Could not verify the current input focus; input cancelled.',
  '该控件不支持后台虚拟输入': 'This control does not support background virtual input.',
  '缺少窗口编号': 'Missing window ID.',
  '缺少 UIAutomation 组件，无法读取界面树': 'UIAutomation is unavailable; cannot read the UI tree.',
  '文本过长': 'Text is too long.',

  // schedule.mjs
  '支持的格式：every <n>m|h|d、daily HH:MM、weekdays HH:MM、once <ISO 时间>':
    'Supported formats: every <n>m|h|d, daily HH:MM, weekdays HH:MM, once <ISO time>',
  '时区必须是 IANA 时区名称字符串，例如 Asia/Shanghai':
    'Time zone must be an IANA time zone name string, such as Asia/Shanghai.',
  '时区名称不能为空': 'Time zone name cannot be empty.',
  'parseSchedule 的 options 必须是对象': 'parseSchedule options must be an object.',
  '时间表必须是字符串': 'Schedule must be a string.',
  '时间表不能为空': 'Schedule cannot be empty.',
  '时间表必须是字符串或 parseSchedule 返回的对象':
    'Schedule must be a string or an object returned by parseSchedule.',
  'every 时间表需要整数 value 与单位 unit（m/h/d）':
    'every schedule requires an integer value and a unit (m/h/d).',
  'every 时间表的 intervalMs 与 value/unit 不一致':
    'every schedule intervalMs does not match value/unit.',
  '下一次触发时间超出支持范围（9999-12-31 之后）':
    'Next run time is outside the supported range (after 9999-12-31).',
  '无法在合理范围内找到下一次触发时间，请检查时区数据':
    'Could not find the next run time within a reasonable range. Please check the time zone data.',
  '语言参数必须是字符串，例如 zh 或 en':
    'Language parameter must be a string, for example zh or en.',

  // context.mjs
  '上下文参数不合法': 'Invalid context parameters.',
  '上下文预算必须是正数': 'Context budget must be a positive number.',
  '摘要长度上限必须是非负整数': 'Summary length limit must be a non-negative integer.',
  '警告阈值必须在 0 到 1 之间': 'Warning threshold must be between 0 and 1.',
  '语言参数不合法': 'Invalid language parameter.',
  '消息列表必须是数组': 'Messages must be an array.',

  // backup.mjs
  '导出包格式无效': 'Invalid backup format.',
  '导出包内容无效': 'Invalid backup contents.',
  '导出包版本过高，请升级 Pharness': 'This backup requires a newer version of Pharness. Please upgrade Pharness.',
  '导出包过大': 'The backup is too large.',
  '导出包文件路径无效': 'Invalid file path in the backup.',
  '导出包文件路径重复': 'Duplicate file path in the backup.',
  '导出包文件过大': 'The backup contains too many files or a file that is too large.',
  '导入映射无效': 'Invalid ID mapping for import.',
  '导出文件过多': 'There are too many files to export.',
  '导出文件过大': 'A file is too large to export.',
  '无法创建导入前备份': 'Could not create the pre-import backup.',
  '无法读取备份文件': 'Could not read the backup files.',
  '笔记目录不可用，已跳过笔记文件': 'The notes folder is unavailable. Notes files were skipped.',
  '共享记忆目录不可用，已跳过记忆文件': 'The shared memory folder is unavailable. Memory files were skipped.',
  '文件目标目录不安全，已跳过': 'The destination folder is unsafe. The file was skipped.',
  '文件目标不安全，已跳过': 'The destination is unsafe. The file was skipped.',
  '文件写入失败，已跳过': 'Could not write the file. It was skipped.',

  // src-tauri/src/main.rs
  '服务已退出，请检查运行环境': 'The background service exited. Please check your runtime environment.',
  '缺少文件扩展名': 'Missing file extension.',
  '无效的导出文件名': 'Invalid export filename.',
  '无效的对话编号或文件格式': 'Invalid conversation ID or file format.',
  '下载目录中的同名文件过多': 'Too many files with the same name in the Downloads folder.',
  '无效的关闭行为': 'Invalid close behavior.',
  '关闭行为设置无效': 'Invalid close behavior setting.',
}

export const BACKEND_PATTERNS = [
  // service.mjs
  [/^（定时运行：([\s\S]*)）$/, '(Scheduled run: $1)'],

  // store.mjs
  [/^请输入 1 至 (\d+) 个字符$/, 'Please enter 1 to $1 characters.'],
  [/^(.+)需在 0 到 1 之间$/, '$1 must be between 0 and 1.'],

  // knowledge.mjs
  [/^内容不合法或超过 (\d+) 字限制$/, 'Content is invalid or exceeds the $1-character limit.'],
  [/^默认笔记目录不可用，请在知识库页面手动选择已有目录。[\s\S]*$/, 'Default notes directory is unavailable. Please select an existing folder on the Knowledge page.'],

  // gateway.mjs
  [/^模型服务 HTTP (\d+)$/, 'Model service returned HTTP $1.'],
  [/^模型服务拒绝了保存的凭据（HTTP (\d+)），「(.+)」已标记为过期并停止使用，请在「模型路由」重新导入 Key。$/, 'Model service rejected the saved credential (HTTP $1). "$2" has been marked expired and disabled. Please re-import the key in Model Routing.'],
  [/^无法读取「(.+)」保存的密钥，连接已标记为过期，请在「模型路由」重新导入 Key。$/, 'Could not read the saved key for "$1". The connection has been marked expired; please re-import the key in Model Routing.'],
  [/^模型服务拒绝了这个 Key（HTTP (\d+)），已保存的列表未改动。$/, 'Model service rejected this API key (HTTP $1). Your saved list was not changed.'],
  [/^「(.+)」的凭据已过期，请重新导入 Key 后再刷新。$/, 'Credentials for "$1" have expired. Please re-import the key before refreshing.'],
  [/^模型 (.+) 已不存在（HTTP (\d+)），已从本地列表移除，请重试。$/, 'Model "$1" no longer exists (HTTP $2) and was removed from your local list. Please try again.'],

  // desktop.mjs
  [/^本地资料夹中没有字段：(.+)$/, 'Field not found in local profile: $1'],
  [/^按键 (.+)$/, 'Key $1'],
  [/^按下 (.+)$/, 'Press $1'],
  [/^滚动 (up|down|left|right) (\d+)$/, 'Scroll $1 $2'],
  [/^控件 (\S+) 坐标 \((-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)\)$/, 'Control $1 at ($2, $3)'],
  [/^控件 (\S+)$/, 'Control $1'],
  [/^坐标 \((-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)\)$/, 'Coordinates ($1, $2)'],
  [/^选定目标窗口「(.*)」$/, 'Focus window "$1"'],
  [/^点击「(.*)」$/, 'Click "$1"'],
  [/^点击坐标 \((-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)\)$/, 'Click ($1, $2)'],
  [/^在「(.*)」输入文字$/, 'Type text in "$1"'],
  [/^共 (\d+) 个窗口$/, '$1 windows'],
  [/^共 (\d+) 个节点$/, '$1 nodes'],
  [/^(\d+) 字节，(\d+x\d+)，涂黑 (\d+) 处$/, '$1 bytes, $2, $3 redacted'],
  [/^(\d+) 字节，(\d+x\d+)，发送原图$/, '$1 bytes, $2, original image sent'],
  [/^(\d+) 字节，(\d+x\d+)，未发送图像$/, '$1 bytes, $2, image not sent'],

  // desktop/darwin.mjs, linux.mjs, mac.js
  [/^不支持的按键名：(.+)$/, 'Unsupported key name: $1'],
  [/^不支持的修饰键：(.+)$/, 'Unsupported modifier key: $1'],
  [/^当前 macOS 适配器不支持按键：(.+)$/, 'The current macOS adapter does not support key: $1'],
  [/^(\S+) 坐标必须是有效数字$/, 'Coordinate $1 must be a valid number.'],
  [/^(\S+) 必须是 (-?\d+)\.\.(-?\d+) 之间的整数$/, '$1 must be an integer between $2 and $3.'],
  [/^找不到系统命令 (.+)$/, 'System command not found: $1'],
  [/^目标窗口中没有可在后台滚动的(纵向|横向)滚动条，未执行滚动$/, 'The target window has no scroll bar that can be scrolled in the background; nothing was scrolled.'],

  // prompt-optimizer.mjs
  [/^(\S+) 必须是字符串数组$/, '$1 must be an array of strings.'],
  [/^type 必须是 (.+) 之一$/, 'type must be one of: $1.'],

  // schedule.mjs
  [/^(.+) 必须是有限的毫秒时间戳数字或有效的 Date 对象$/, '$1 must be a finite millisecond timestamp number or a valid Date object.'],
  [/^(.+) 必须是整数毫秒时间戳$/, '$1 must be an integer millisecond timestamp.'],
  [/^(.+) 超出支持的时间范围（1900-01-01 至 9999-12-31）$/, '$1 is outside the supported time range (1900-01-01 to 9999-12-31).'],
  [/^无效的时区名称：“([\s\S]*?)”，请使用 IANA 时区名，例如 Asia\/Shanghai 或 America\/New_York$/, 'Invalid time zone name: "$1". Use an IANA time zone name such as Asia/Shanghai or America/New_York.'],
  [/^时区名称过长（最多 (\d+) 个字符）$/, 'Time zone name is too long (at most $1 characters).'],
  [/^间隔格式无效：“([\s\S]*?)”，应为正整数加单位 m（分钟）\/h（小时）\/d（天），例如 every 15m$/, 'Invalid interval format: "$1". Use a positive integer with unit m (minutes), h (hours), or d (days), for example every 15m.'],
  [/^不支持的间隔单位：“([\s\S]*?)”，只能是 m、h 或 d$/, 'Unsupported interval unit: "$1". Use m, h, or d.'],
  [/^间隔数值不能有前导零：“([\s\S]*?)”$/, 'Interval value cannot have leading zeros: "$1".'],
  [/^间隔超出范围：“([\s\S]*?)”，必须在 1 分钟到 30 天之间$/, 'Interval is out of range: "$1". It must be between 1 minute and 30 days.'],
  [/^时间格式无效：“([\s\S]*?)”，(daily|weekdays) 需要两位数的 24 小时制 HH:MM，例如 09:05$/, 'Invalid time format: "$1". $2 requires a two-digit 24-hour HH:MM time, for example 09:05.'],
  [/^时间超出范围：“([\s\S]*?)”，小时应为 00-23，分钟应为 00-59$/, 'Time is out of range: "$1". Hours must be 00-23 and minutes 00-59.'],
  [/^一次性时间格式无效：“([\s\S]*?)”，应为 ISO 时间，例如 2026-03-08T09:00 或 2026-03-08T09:00:00\+08:00$/, 'Invalid one-time time format: "$1". Use an ISO time, for example 2026-03-08T09:00 or 2026-03-08T09:00:00+08:00.'],
  [/^无效日期：“([\s\S]*?)”，月份应为 01-12$/, 'Invalid date: "$1". Month must be 01-12.'],
  [/^无效日期：“([\s\S]*?)”，(\d{4}) 年 (\d+) 月没有第 (\d+) 天$/, 'Invalid date: "$1". Year $2, month $3 has no day $4.'],
  [/^无效时间：“([\s\S]*?)”，小时应为 00-23，分钟和秒应为 00-59$/, 'Invalid time: "$1". Hours must be 00-23; minutes and seconds must be 00-59.'],
  [/^无效的时区偏移：“([\s\S]*?)”，范围应在 -18:00 到 \+18:00 之间$/, 'Invalid time zone offset: "$1". Range must be between -18:00 and +18:00.'],
  [/^一次性时间超出支持范围：“([\s\S]*?)”（1900-01-01 至 9999-12-31）$/, 'One-time timestamp is outside the supported range: "$1" (1900-01-01 to 9999-12-31).'],
  [/^时间表过长（最多 (\d+) 个字符）$/, 'Schedule is too long (at most $1 characters).'],
  [/^无法识别的时间表：“([\s\S]*?)”。支持的格式：every <n>m\|h\|d、daily HH:MM、weekdays HH:MM、once <ISO 时间>$/, 'Unrecognized schedule: "$1". Supported formats: every <n>m|h|d, daily HH:MM, weekdays HH:MM, once <ISO time>'],
  [/^未知的时间表类型：“([\s\S]*?)”。支持的格式：every <n>m\|h\|d、daily HH:MM、weekdays HH:MM、once <ISO 时间>$/, 'Unknown schedule type: "$1". Supported formats: every <n>m|h|d, daily HH:MM, weekdays HH:MM, once <ISO time>'],
  [/^(\S+) 时间表需要 0-23 的整数 hour 与 0-59 的整数 minute$/, '$1 schedule requires an integer hour 0-23 and an integer minute 0-59.'],
  [/^不支持的语言：“([\s\S]*?)”，只支持 zh 或 en$/, 'Unsupported language: "$1". Only zh and en are supported.'],

  // src-tauri/src/main.rs
  [/^无法在下载目录创建文件：([\s\S]+)$/, 'Could not create file in Downloads folder: $1'],
  [/^写入未完成：([\s\S]+)$/, 'Write incomplete: $1'],
]
