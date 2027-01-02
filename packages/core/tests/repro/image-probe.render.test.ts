import { getConfiguredImageService, getImage } from "astro:assets";
import { expect, test, vi } from "vitest";

import { canOptimizeImage } from "../../src/media/responsive.js";

test("checking image support generates only the requested URL for Cloudflare workerd", async () => {
	const service = await getConfiguredImageService();
	const urls = vi.spyOn(service, "getURL");
	try {
		const image = {
			src: "https://quality.example.com/photo.jpg",
			width: 1200,
			height: 800,
		};
		const supported = await canOptimizeImage(
			(options) => getImage({ ...options, layout: "constrained" }),
			image,
			{ entrypoint: "@astrojs/cloudflare/image-service-workerd", config: {} },
		);
		expect(supported).toBe(true);
		expect(urls).toHaveBeenCalledTimes(1);

		const rendered = await getImage({ ...image, layout: "constrained" });
		expect(rendered.srcSet.values.length).toBeGreaterThan(1);
	} finally {
		urls.mockRestore();
	}
});

const photo = { src: "https://quality.example.com/photo.jpg", width: 1200, height: 800 };
const custom = { entrypoint: "custom-service", config: {} };

test("a custom service can reject a larger responsive variant before rendering", async () => {
	const service = await getConfiguredImageService();
	const original = service.getURL.bind(service);
	const urls = vi.spyOn(service, "getURL").mockImplementation((options, ...rest) => {
		if (Number(options.width) > 2048) throw new Error("width exceeds service limit");
		return original(options, ...rest);
	});
	try {
		expect(
			await canOptimizeImage(
				(options) => getImage({ ...options, layout: "constrained" }),
				photo,
				custom,
			),
		).toBe(false);
		expect(urls.mock.calls.some(([options]) => options.width === 2400)).toBe(true);
	} finally {
		urls.mockRestore();
	}
});

test("custom services that reject empty widths still receive the default layout", async () => {
	const supported = await canOptimizeImage(
		(options) => {
			if (options.widths?.length === 0) throw new Error("empty widths");
			return getImage({ ...options, layout: "constrained" });
		},
		photo,
		custom,
	);
	expect(supported).toBe(true);
});
