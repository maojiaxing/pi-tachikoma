export const meta = {
  name: "deep-research",
  description: "从多个角度检索一手资料、交叉核对，并汇总带引用的研究报告",
  phases: ["检索", "核对", "报告"]
};
const question = typeof args === "string" ? args : args.question;
const angles = ["官方文档与规范", "真实实现与限制", "不同方案与反例"];
const verified = await pipeline(
  angles,
  (angle) => agent("研究问题：" + question + "\n角度：" + angle + "。使用允许的网页工具检索一手来源。每条结论给出处 URL、明确限制；证据不足就说明，不要编造。", { label: angle, phase: "检索" }),
  (finding, angle) => agent("交叉核对研究问题：" + question + "\n角度：" + angle + "\n待核对结果：" + finding + "\n仅保留可由一手来源支持的结论，指出冲突和未知。", { label: angle, phase: "核对" })
);
await agent("整理研究报告：" + question + "\n已核对资料：" + JSON.stringify(verified.filter((value) => value !== null)) + "\n给出结论、证据 URL、权衡与不确定性。用用户提问的语言回答。", { phase: "报告" });
