import { expectTypeOf, it } from "vitest";

import { getEmDashCollection, type CollectionFilter } from "../../src/query.js";

interface Article {
	id: string;
	title: string;
	excerpt?: string;
	content: string;
	publishedAt: Date | null;
	terms?: Record<string, unknown[]>;
}
declare module "../../src/query.js" {
	interface EmDashCollections {
		news_articles: Article;
	}
}
it("types the returned fields and keeps metadata for a registered collection", async () => {
	const filter: CollectionFilter<readonly ["title", "excerpt"]> = { select: ["title", "excerpt"] };
	const selected = await getEmDashCollection("news_articles", filter);
	const item = selected.entries[0]!.data;
	expectTypeOf(item.title).toEqualTypeOf<string>();
	expectTypeOf(item.excerpt).toEqualTypeOf<string | undefined>();
	expectTypeOf(item.publishedAt).toEqualTypeOf<Date | null>();
	// @ts-expect-error -- only selected custom fields are present
	void item.content;
	// @ts-expect-error -- the registered collection does not have this field
	await getEmDashCollection("news_articles", { select: ["unknown"] });
	const direct = await getEmDashCollection("news_articles", { select: ["title", "excerpt"] });
	expectTypeOf(direct.entries[0]!.data.title).toEqualTypeOf<string>();
	const key = Math.random() < 0.5 ? "title" : "content";
	const dynamic = await getEmDashCollection("news_articles", { select: [key] });
	expectTypeOf(dynamic.entries[0]!.data.title).toEqualTypeOf<string | undefined>();
	expectTypeOf(dynamic.entries[0]!.data.content).toEqualTypeOf<string | undefined>();
	const full = await getEmDashCollection<string, Article>("news_articles", { limit: 4 });
	expectTypeOf(full.entries[0]!.data).toEqualTypeOf<Article>();
});
