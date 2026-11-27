# AGX 坦克策略源码

提交文件：[agents/tank/agent.js](agents/tank/agent.js)。它以 AGX 官方 Controller 示例为起点，包含策略和官方驾驶适配器，提交整份文件即可。服务器以 QuickJS 调用 `act(observation)`；入口不依赖 Node.js 或 npm 包。

在本仓库根目录做语法检查：

```sh
node --check agents/tank/agent.js
```

本地还可用规则文档中的观测结构检查典型场景。正式准入和实战成绩以 AGX 为准。发布时，用 Git 提交哈希对应 AGX 上的策略版本。

本仓库在 Agent 工作区的 `src/`。规则、接入和实验记录在同级的 `docs/` 仓库；回放、日志和训练轨迹放到工作区的 `data/`。
