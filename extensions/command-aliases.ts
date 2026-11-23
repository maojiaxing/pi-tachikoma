import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** 内置命令别名：/clear → /new，/exit → /quit。 */
export default function commandAliasesExtension(pi: ExtensionAPI): void {
	pi.registerCommand("clear", {
		description: "开启全新会话（/new 的别名）",
		handler: async (_args, ctx) => {
			const result = await ctx.newSession();
			// A successful replacement invalidates ctx; only a cancelled switch may use its UI.
			if (result.cancelled) ctx.ui.notify("已取消新建会话", "info");
		},
	});

	pi.registerCommand("exit", {
		description: "退出 Pi（/quit 的别名）",
		handler: async (_args, ctx) => {
			ctx.shutdown();
		},
	});
}
