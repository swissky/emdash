import { env } from "cloudflare:workers";
import { Kysely, sql, type CompiledQuery } from "kysely";
import { afterAll, beforeAll, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import type { Database } from "../../src/database/types.js";
import { emdashLoader } from "../../src/loader.js";
import { runWithContext } from "../../src/request-context.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { resetD1Schema } from "./d1-schema.js";

const queries: CompiledQuery[] = [];
const db = new Kysely<Database>({
	dialect: new RawBindingD1Dialect({ database: env.DB }),
	log(event) {
		if (event.level === "query") queries.push(event.query);
	},
});
const registry = new SchemaRegistry(db);
beforeAll(async () => {
	await resetD1Schema(db);
	await runMigrations(db);
	await registry.createCollection({
		slug: "articles",
		label: "Articles",
		labelSingular: "Article",
	});
	for (const [slug, type] of [
		["title", "string"],
		["excerpt", "text"],
		["content", "portableText"],
		["pinned", "boolean"],
	] as const) {
		await registry.createField("articles", { slug, label: slug, type });
	}
	const content = JSON.stringify([
		{ _type: "block", children: [{ _type: "span", text: "Magazine ".repeat(1000) }] },
	]);
	for (let i = 1; i <= 2000; i += 250) {
		await sql`WITH RECURSIVE seq(i) AS (VALUES(CAST(${i} AS INTEGER)) UNION ALL SELECT i+1 FROM seq WHERE i<${i + 249})
 INSERT INTO ec_articles(id,slug,status,locale,translation_group,deleted_at,published_at,title,excerpt,content,pinned)
 SELECT printf('%026d',i),'article-'||i,CASE WHEN i%7=0 THEN 'draft' ELSE 'published' END,
 CASE WHEN i%100=0 THEN 'fr' ELSE 'en' END,printf('%026d',i),CASE WHEN i%31=0 THEN '2026-01-01' END,
 datetime(1700000000+i/3,'unixepoch'),'Post '||i,'Summary '||i,${content},i%2 FROM seq`.execute(db);
	}
});

afterAll(async () => {
	await db.destroy();
});
async function sample(locale: string, select?: readonly string[], cursor?: string) {
	queries.length = 0;
	const result = await runWithContext({ db, editMode: false }, () =>
		emdashLoader().loadCollection({
			collection: "_emdash",
			filter: {
				type: "articles",
				orderBy: { published_at: "desc" },
				locale,
				limit: 20,
				select,
				cursor,
			},
		}),
	);
	if ("error" in result) throw result.error;
	expect(queries).toHaveLength(1);
	const [q] = queries;
	const raw = await env.DB.prepare(q.sql)
		.bind(...q.parameters)
		.all();
	expect(raw.meta.rows_written).toBe(0);
	return {
		entries: result.entries,
		next:
			"nextCursor" in result && typeof result.nextCursor === "string"
				? result.nextCursor
				: undefined,
		reads: raw.meta.rows_read,
		bytes: new TextEncoder().encode(JSON.stringify(raw.results)).length,
	};
}
const fields = ["title", "excerpt", "pinned"];
it("reduces the D1 result before mapping and keeps page boundaries", async () => {
	const full = await sample("en");
	const list = await sample("en", fields);
	expect(list.next).toBeTruthy();
	expect(list.next).toEqual(full.next);
	expect(list.entries.map((e) => e.id)).toEqual(full.entries.map((e) => e.id));
	expect(list.entries[0].data.content).toBeUndefined();
	expect(typeof list.entries[0].data.pinned).toBe("boolean");
	expect(list.bytes).toBeLessThan(full.bytes / 2);
	expect(list.reads).toEqual(full.reads);
	const next = await sample("en", fields, list.next);
	const ids = [...list.entries, ...next.entries].map((e) => e.id);
	expect(ids).toEqual(
		Array.from({ length: 2000 }, (_, i) => 2000 - i)
			.filter((i) => i % 7 && i % 31 && i % 100)
			.slice(0, 40)
			.map((i) => "article-" + i),
	);
});
it("distinguishes absent fields from an empty list on D1", async () => {
	await expect(sample("en", ["title", "missing_column"])).rejects.toMatchObject({
		name: "MissingSelectedFieldError",
	});
	expect((await sample("it", ["title"])).entries).toHaveLength(0);
});
