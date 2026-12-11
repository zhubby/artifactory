<!--
[INPUT]: shadcn/ui New York Neutral、场景原型与控制台业务合同。
[OUTPUT]: 提供设计规范、原型启动和页面评审入口。
[POS]: Artifactory 设计系统目录入口。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# Artifactory 设计系统

Artifactory 控制台和产品原型采用 shadcn/ui New York Neutral 和 Tailwind CSS 4。黑白灰是导航、表单、菜单和数据面的共同底色。图标、文字和少量语义色标识状态。[视觉基准](MASTER.md)

## 设计规范

| 文档 | 内容 |
| --- | --- |
| [控制台界面规范](../../docs/design-system.md) | 语义颜色、工作台、列表、构建详情与交互合同 |
| [设计基准](MASTER.md) | 排版、边界、圆角、焦点和浅深主题 |
| [组件规范](COMPONENTS.md) | 基础组件的用法和相应分册 |
| [产品蓝图](PRODUCT.md) | 页面层级、角色旅程和对象状态 |
| [同步矩阵](SYNCHRONIZATION.md) | 生产组件、设计要求和原型页面的对应关系 |
| [主题令牌](tokens.json) | 机器可读主题与语义映射 |

## 可操作原型

原型使用本地示例数据，操作结果保存在浏览器中。安装 `web/` 的锁定依赖后，从仓库根目录执行以下命令。直接用浏览器打开生成的 HTML。

```sh
bun design-system/artifactory/prototype/build.mjs /tmp/artifactory-prototype.html
```

构建将 Tailwind 样式、模块、字体和品牌资源写入离线 HTML。[原型源码入口](prototype/index.html)

| 深链 | 场景 |
| --- | --- |
| `#login` | 登录与认证入口 |
| `#workspaces` | 搜索、选择和创建工作空间 |
| `#overview`、`#projects` | 工作空间概览和项目目录 |
| `#project/orbital/releases` | 版本列表和创建 |
| `#release/2.4.0/orbital` | 版本详情、构建入口和交付 |
| `#build/1048` | 构建过程、执行证据及制品 |
| `#nodes`、`#node/studio` | 原生节点目录与详情 |
| `#settings/general` | 工作空间设置 |
| `#design` | 基础控件、主题与状态示例 |

从登录页经工作空间和项目进入版本或构建，可以连续检查导航、表单、表格和浮层。评审应覆盖浅色、深色、键盘操作以及窄屏的局部滚动。
