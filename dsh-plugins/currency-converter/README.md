# 汇率换算

在 DSH 侧栏打开「汇率换算」，选择起始币种、目标币种和最多 6 个中转币种。输入金额与正整数倍数后，可以查看每一步的换算结果、累计汇率和数据时间。切换路线或反转整条链时会重新取价。

在 DSH 的「插件 → 添加插件」中选择 `dsh-plugins/currency-converter` 的绝对路径。默认路线为 JPY → CNY，无需配置密钥即可使用参考汇率。

## 数据源

| 模式 | 提供方 | 使用条件 | 快照复用时间 |
| --- | --- | --- | --- |
| 参考汇率 | [Frankfurter](https://frankfurter.dev/) | 无需密钥 | 15 分钟 |
| 盘中实时 | [Twelve Data](https://twelvedata.com/docs/currencies/exchange-rate) | 在设置中输入自己的 API Key，点「测试并保存」 | 60 秒 |

手动刷新会跳过新鲜缓存。实时取价失败时，会优先尝试同一来源的整条路线缓存，再尝试整条路线的参考汇率。界面会标明来源和回退原因。一次结果只使用一个供应商。

金额与汇率按十进制精确相乘，每一步保留完整精度，仅显示时四舍五入。修改金额和倍数只触发本地重算。结果仅供估算，未计入手续费和点差。

## 数据与凭据

- Host 的 `currencyConverter` 服务通过 `connection` 接收已认证窗口请求，使用 `credentials` 和 `storageDomain`。插件不注册模型工具。
- 取价请求发送币种代码，金额和倍数留在本地。只有 Twelve Data 请求会在授权头中携带密钥。
- 密钥保存在 DSH 凭据记录 `currency-converter/twelve-data`。本地凭据提供方使用明文 `$DSH_HOME/.credentials.yaml`，以相同系统用户运行的进程可能读到该文件。卸载前可在设置中移除密钥。
- 取价模式和路线快照保存在 `currency_converter` 存储域。当前输入和路线保留在页面内存中，刷新页面后恢复默认值。

移植来源及计算约定见 [来源说明](PROVENANCE.md)。
