import { useLang } from "./I18nProvider";
import type { ReactFlowProps } from "@xyflow/react";

const directions: Record<string, string> = { left: "左", right: "右", up: "上", down: "下" };
const chinese: ReactFlowProps["ariaLabelConfig"] = {
  "node.a11yDescription.default": "按回车或空格选择节点，按 Delete 删除，按 Esc 取消。",
  "node.a11yDescription.keyboardDisabled": "按回车或空格选择节点，用方向键移动，按 Delete 删除，按 Esc 取消。",
  "node.a11yDescription.ariaLiveMessage": ({ direction, x, y }) =>
    `节点已向${directions[direction] ?? direction}移动，新坐标为（${x}，${y}）。`,
  "edge.a11yDescription.default": "按回车或空格选择连线，按 Delete 删除，按 Esc 取消。",
  "controls.ariaLabel": "画布控制",
  "controls.zoomIn.ariaLabel": "放大",
  "controls.zoomOut.ariaLabel": "缩小",
  "controls.fitView.ariaLabel": "适应画布",
  "controls.interactive.ariaLabel": "切换交互模式",
  "minimap.ariaLabel": "缩略图",
  "handle.ariaLabel": "连接端口",
};

export function useFlowLabels() {
  return useLang().lang === "zh" ? chinese : undefined;
}
