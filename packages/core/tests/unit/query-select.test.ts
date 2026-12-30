import { sql } from "kysely";
import { beforeEach, afterEach, expect, it, vi } from "vitest";

import { ContentRepository } from "../../src/database/repositories/content.js";
import { RevisionRepository } from "../../src/database/repositories/revision.js";
import { __setObjectCacheBackendForTests } from "../../src/object-cache/index.js";
import { getEmDashCollection } from "../../src/query.js";
import { runWithContext } from "../../src/request-context.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { createPostFixture } from "../utils/fixtures.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../utils/test-db.js";

vi.mock("astro:content", async () => {
	const { emdashLoader } = await import("../../src/loader.js");
	return {
		getLiveCollection: (collection: string, filter: never) =>
			emdashLoader().loadCollection({ collection, filter }),
	};
});

describeEachDialect("collection field selection", (dialect) => {
	let ctx: DialectTestContext;
	let id: string;
	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		const repo = new ContentRepository(ctx.db);
		for (const title of ["Alpha", "Beta", "Gamma"]) {
			const item = await repo.create(
				createPostFixture({
					slug: title.toLowerCase(),
					data: {
						title,
						content: [{ _type: "block", children: [{ _type: "span", text: "Body " + title }] }],
					},
				}),
			);
			await repo.publish("post", item.id);
			if (title === "Alpha") id = item.id;
		}
	});
	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("isolates shapes and shares identical selections within a request", async () => {
		await runWithContext({ db: ctx.db, editMode: false }, async () => {
			const list = await getEmDashCollection("post", { select: ["title"], locale: "en" });
			expect(list.error).toBeUndefined();
			expect(list.entries).toHaveLength(3);
			expect(list.entries[0].data).not.toHaveProperty("content");
			expect(list.entries[0].data.publishedAt).toBeInstanceOf(Date);
			const meta = await getEmDashCollection("post", {
				select: ["slug", "publishedAt", "bylines", "terms"],
				locale: "en",
			});
			expect(meta.entries[0].data).toMatchObject({
				slug: list.entries[0].data.slug,
				publishedAt: list.entries[0].data.publishedAt,
				bylines: [],
				terms: {},
			});
			expect(meta.entries[0].data).not.toHaveProperty("title");
			const full = await getEmDashCollection("post", { locale: "en" });
			expect(full.entries[0].data.content).toBeTruthy();
			const body = await getEmDashCollection("post", { locale: "en", select: ["content"] });
			expect(body.entries[0].data).not.toHaveProperty("title");
			expect(body.entries[0].data.content).toEqual(full.entries[0].data.content);
			expect(
				(await getEmDashCollection("post", { select: ["title", "title"], locale: "en" })).entries,
			).toBe(list.entries);
		});
	});
	it("keeps projected and complete lists separate across requests and publication", async () => {
		const store = new Map<string, string>();
		__setObjectCacheBackendForTests(
			{
				get: async (key) => store.get(key) ?? null,
				set: async (key, value) => {
					store.set(key, value);
				},
				delete: async (key) => {
					store.delete(key);
				},
			},
			{ revalidate: 1000, defaultTtl: 3600 },
		);
		let queries = 0;
		const db = ctx.db.withPlugin({
			transformQuery({ node }) {
				queries++;
				return node;
			},
			async transformResult({ result }) {
				return result;
			},
		});
		const read = (select?: readonly string[]) =>
			runWithContext({ db, editMode: false }, () => {
				const filter = { limit: 1, locale: "en", orderBy: { title: "asc" } } as const;
				return select
					? getEmDashCollection("post", { ...filter, select })
					: getEmDashCollection("post", filter);
			});
		const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
		try {
			const cold = await read(["title"]);
			expect(cold.entries[0].data.title).toBe("Alpha");
			await flush();
			const count = queries;
			const warm = await read(["title", "title"]);
			expect(queries).toBe(count);
			expect(warm.nextCursor).toEqual(cold.nextCursor);
			expect(warm.entries[0].data).not.toHaveProperty("content");
			expect(warm.entries[0].data).not.toHaveProperty("liveRevisionId");
			const full = await read();
			expect(full.entries[0].data.content).toBeTruthy();
			await flush();
			const meta = await read([]);
			expect(meta.entries[0].data).not.toHaveProperty("title");
			expect(meta.nextCursor).toEqual(cold.nextCursor);
			await flush();
			await new ContentRepository(ctx.db).unpublish("post", id);
			await flush();
			for (const result of [await read(["title"]), await read(), await read([])]) {
				expect(result.entries[0].id).toBe("beta");
			}
		} finally {
			__setObjectCacheBackendForTests(null);
		}
	});
	it("keeps unpublished fields out of a projected draft", async () => {
		const rev = await new RevisionRepository(ctx.db).create({
			collection: "post",
			entryId: id,
			data: { title: "Draft title", content: [{ private: true }] },
		});
		await new ContentRepository(ctx.db).setDraftRevision("post", id, rev.id);
		const list = await runWithContext(
			{ db: ctx.db, editMode: false, preview: { collection: "post", id } },
			() => getEmDashCollection("post", { select: ["title"] }),
		);
		const draft = list.entries.find((e) => e.id === "alpha");
		expect(draft?.data.title).toBe("Draft title");
		expect(draft?.data).not.toHaveProperty("content");
	});
	it("paginates by a hidden sort field with a bucketed limit", async () => {
		await runWithContext({ db: ctx.db, editMode: false }, async () => {
			const filter = { select: [], limit: 1, orderBy: { title: "asc" } } as const;
			const first = await getEmDashCollection("post", filter);
			expect(first.entries[0].id).toBe("alpha");
			expect(first.entries[0].data).not.toHaveProperty("title");
			expect(first.nextCursor).toBeTruthy();
			const next = await getEmDashCollection("post", { ...filter, cursor: first.nextCursor });
			expect(next.entries[0].id).toBe("beta");
			expect(next.entries[0].data).not.toHaveProperty("title");
		});
	});
	it("keeps stored fields with names inherited from Object", async () => {
		await new SchemaRegistry(ctx.db).createField("post", {
			slug: "constructor",
			type: "string",
			label: "Constructor",
		});
		await sql`UPDATE ec_post SET "constructor"='Example' WHERE locale='en'`.execute(ctx.db);
		const list = await runWithContext({ db: ctx.db, editMode: false }, () =>
			getEmDashCollection("post", { locale: "en", select: ["constructor"] }),
		);
		expect(list.error).toBeUndefined();
		expect(list.entries[0].data).toHaveProperty("constructor", "Example");
	});
	it("selects declared alias names without returning database system values", async () => {
		const registry = new SchemaRegistry(ctx.db);
		for (const slug of ["oid", "rowid"]) {
			const read = () =>
				runWithContext({ db: ctx.db, editMode: false }, () =>
					getEmDashCollection("post", { select: [slug] }),
				);
			expect((await read()).error).toBeDefined();
			// SQLite rejects ALTER TABLE for these aliases. PostgreSQL allows both field names.
			if (dialect === "sqlite") continue;
			await registry.createField("post", { slug, type: "string", label: slug });
			const list = await read();
			expect(list.error).toBeUndefined();
			expect(list.entries[0].data[slug]).toBeNull();
		}
		if (dialect === "postgres") {
			const list = await runWithContext({ db: ctx.db, editMode: false }, () =>
				getEmDashCollection("post", { select: ["xmin"] }),
			);
			expect(list.entries).toEqual([]);
			expect(list.error).toBeDefined();
		}
	});
	it("rejects malformed or absent fields without falling back to full rows", async () => {
		for (const field of ["*", "title,content", "not_a_column", "post.title", "_emdash_terms"]) {
			const list = await runWithContext({ db: ctx.db, editMode: false }, () =>
				getEmDashCollection("post", { select: [field] }),
			);
			expect(list.error, field).toBeTruthy();
			if (field === "not_a_column") expect(list.error?.name).toBe("MissingSelectedFieldError");
			else expect(list.error?.name).not.toBe("MissingSelectedFieldError");
			expect(list.entries).toEqual([]);
		}
	});
});
