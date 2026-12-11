/**
 * [INPUT]: 依赖 WorkspaceChooser 的会话检查与目录读取。
 * [OUTPUT]: 提供工作空间目录。
 * [POS]: 登录与注册完成后的默认入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { WorkspaceChooser } from "@/components/workspace-chooser";

export default function Page() {
  return <WorkspaceChooser />;
}
