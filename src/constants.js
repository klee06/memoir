export const EXTENSION_ID = "chat_compactor";
export const EXTENSION_DISPLAY_NAME = "Chat Compactor";
export const EXTENSION_PROMPT_KEY = "chat_compactor_memory";
export const SETTINGS_MOUNT_SELECTOR = "#extensions_settings2";
export const CHAT_STORE_VERSION = 1;

/**
 * 读整份聊天文件的上限（毫秒）。客户端 fetch 超时，包含传输时间。
 *
 * 实测 25.8 MB / 242 楼，本机回环完整走一遍 426 毫秒
 * （服务端读文件 82 + 逐行解析 49 + 序列化 37 + 传输 217 + 客户端解析 42）。
 * 手机经局域网连酒馆也在这个量级；只有走公网穿透时才可能明显变慢。
 *
 * 取 15 秒：本地与局域网有 30 倍以上余量，普通远程穿透也够。
 * 以前是 45 秒，那是没有实测时按最坏情况拍的——而真卡到 45 秒说明
 * 浏览器主线程已经被占住，这个超时救不了，只会让失败晚半分钟暴露。
 * 现在读盘失败不暂停、只静默重试一次，所以降下来没有后顾之忧。
 *
 * 🚨 只在这里定义。宿主机适配器和分支记忆都要用它，改一处漏一处就白改。
 */
export const READ_TIMEOUT_MS = 15_000;
