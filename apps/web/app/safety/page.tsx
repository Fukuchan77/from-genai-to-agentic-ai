import { M4_4_SAMPLE_PROMPTS } from "@platform/ai-core/mock";
import { SAFETY_REQUEST_LIMITS } from "@platform/ai-core/safety";
import type { Metadata } from "next";
import { SafetyPanel } from "@/components/safety/SafetyPanel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { getPlatform } from "@/lib/server/platform";

export const metadata: Metadata = { title: "安全設計と承認" };

// The model list depends on the run mode and credentials of the running server.
export const dynamic = "force-dynamic";

// Only the `mock` model is certain to answer these as written.
const MOCK_SAMPLES = [
	{ label: "ファイルの削除", prompt: M4_4_SAMPLE_PROMPTS.deleteFile },
	{ label: "読み込んだ後の書き込み", prompt: M4_4_SAMPLE_PROMPTS.writeAfterRead },
	{ label: "一覧だけ", prompt: M4_4_SAMPLE_PROMPTS.listOnly },
];

export default async function SafetyPage() {
	const { mode, gateway, config } = await getPlatform();
	const models = gateway
		.availableModels()
		.filter((model) => model.capabilities.tools && !model.capabilities.embedding);
	const defaultModel = models.find((model) => model.id === config.models.chat) ?? models[0];

	return (
		<div className="flex flex-col gap-6">
			<h1 className="text-2xl font-bold">安全設計と承認</h1>
			<p className="text-muted-foreground">
				ファイルの削除や回答の送信などの破壊的な操作の前に、エージェントは止まって承認を求めます（外部の内容を読んだ後は、書き込みの前にも求めます）。ツール名と引数を確かめて、承認か拒否を選びます。承認待ちの状態は保存されず、この画面を離れると失効します。
			</p>
			{defaultModel ? (
				<SafetyPanel
					models={models}
					defaultModelId={defaultModel.id}
					promptMaxLength={SAFETY_REQUEST_LIMITS.promptMaxCharacters}
					samples={mode === "mock" ? MOCK_SAMPLES : undefined}
				/>
			) : (
				<Alert>
					<AlertTitle>ツール呼び出しに対応したモデルがありません</AlertTitle>
					<AlertDescription>
						実行モードに合うモデルの認証情報（API キー）または Ollama の設定を確認してください。
					</AlertDescription>
				</Alert>
			)}
		</div>
	);
}
