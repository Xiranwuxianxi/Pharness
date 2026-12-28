# OpenWorker（参考）

来源：https://github.com/andrewyng/openworker （读取日期 2026-12-28，MIT License，许可全文见同目录 `LICENSE`）。

本项目在 v0.31 的联网查资料功能里参考了它的设计：可插拔的搜索服务（每个服务一把 Key）、
读取网页前的地址检查（每一跳都查）、搜索服务读取失败时退回本机读取。
`apps/projects/search.mjs` 与 `apps/projects/webfetch.mjs` 是按该设计独立编写的，没有复制其代码。
