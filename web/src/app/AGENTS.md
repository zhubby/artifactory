# web/src/app/
> L2 | Parent: ../AGENTS.md

成员列表
AGENTS.md: 本目录职责、成员和依赖入口。
apple-icon.png: PNG；apple-icon配置或静态资源。
error.tsx: 通知安全故障文案并保留重试和返回入口。
favicon.ico: 从 icon.svg 导出 16、32、48px 的中性色浏览器回退图标。
globals.css: 加载 shadcn/ui、Tailwind 与本地字体。中英文使用 MiSans 分片和系统回退。定义全局边框、键盘焦点与减少动效规则。
icon.svg: 深灰底、白色装配 A 浏览器图标，与控制台中性色一致。
layout.tsx: 建立主题与语言上下文。向账户 Provider 传入首页会话检查条件。
manifest.webmanifest: WEBMANIFEST；manifest配置或静态资源。
not-found.tsx: 将未知地址引回已有控制台入口。
page.tsx: 为访客显示公开首页。有会话 Cookie 时复用工作空间入口的会话检查。
public-home.tsx: 组合首屏背景、构建拓扑、流程演示和账户入口。演示使用示例数据。
public-home.module.css: 定义黑白首屏的字形画布、响应式拓扑和指针聚光。
public-home-neon-glyphs.tsx: 在首屏绘制 Neon Glyphs。随可见性与动态效果偏好暂停。
public-home-neon-shaders.ts: 为 Neon Glyphs 编译场景、泛光和合成着色程序。

子目录
docs/: 独立路由或子模块。
join/: 见 join/AGENTS.md。
login/: 见 login/AGENTS.md。
register/: 见 register/AGENTS.md。
workspaces/: 见 workspaces/AGENTS.md。

notifications/: 提供账户收件箱、显式邮箱验证与退订路由。

[PROTOCOL]: Update this header on change, then check AGENTS.md
