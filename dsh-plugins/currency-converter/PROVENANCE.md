# 汇率换算的来源

本插件由 [pro-temp/CurrencyConverter 1.2.1](https://github.com/pro-temp/CurrencyConverter/tree/b4f662ee5047c039a2ef1d856ae1a27562b9baed) 移植。保留多段货币链、逐段精确换算、快照缓存和整链回退的行为，界面与图标为 DSH 重新设计。

- `providers.mjs` 处理 Frankfurter 和 Twelve Data 两个来源，限制请求超时和重试次数。
- `service.mjs` 管理模式、密钥验证、缓存和并发请求。凭据交由 DSH 本地提供方保存。
- `client.js` 使用 BigInt 进行十进制计算，通过 Intl 显示本地化币种名称，跟随 DSH 的主题和语言。

同步上游行为时应同时核对币种链、显示精度、供应商响应、缓存时效和错误回退测试。
