import { bootstrap } from "./src/bootstrap.js";
import { installConsoleCapture } from "./src/services/console-log-service.js";

// 越早越好：入口一执行就装钩子，才能捞到初始化阶段和别的扩展的报错
installConsoleCapture();

bootstrap();