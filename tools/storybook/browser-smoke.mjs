import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

if (["0", "false"].includes(process.env.RUN_BROWSER_TESTS ?? "")) {
    console.log("browser-smoke: skipped (RUN_BROWSER_TESTS is off)");
    process.exit(0);
}

const staticDir = fileURLToPath(new URL("./dist", import.meta.url));
if (!existsSync(join(staticDir, "index.json"))) {
    const built = spawnSync("pnpm", ["run", "build"], { stdio: "inherit" });
    if (built.status !== 0) process.exit(built.status ?? 1);
}

const contentTypes = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".json": "application/json",
    ".css": "text/css",
    ".woff2": "font/woff2",
    ".svg": "image/svg+xml",
};

const server = createServer(async (request, response) => {
    const requestPath = normalize(decodeURIComponent((request.url ?? "/").split("?")[0]));
    const file = join(staticDir, requestPath === "/" ? "index.html" : requestPath);
    if (!file.startsWith(`${staticDir}/`) && file !== join(staticDir, "index.html")) {
        response.writeHead(403).end();
        return;
    }
    try {
        const body = await readFile(file);
        response.writeHead(200, {
            "content-type": contentTypes[extname(file)] ?? "application/octet-stream",
        });
        response.end(body);
    } catch {
        response.writeHead(404).end();
    }
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (address === null || typeof address === "string") throw new Error("storybook server failed");

const index = JSON.parse(await readFile(join(staticDir, "index.json"), "utf8"));
const storyIds = Object.values(index.entries)
    .filter((entry) => entry.type === "story")
    .map((entry) => entry.id);
const pageContentByStoryPrefix = new Map([
    ["pages-clients-detail", "Billing details"],
    ["pages-clients-list", "Companies your organization bills."],
    ["pages-projects-detail", "Work recorded against this project."],
    ["pages-projects-list", "Billable work across all clients."],
    ["pages-time", "Only work authored by you is shown."],
    ["pages-settings-api-keys", "Manage credentials for external integrations."],
    ["pages-settings-general", "Update the organization's identity and lifecycle."],
    ["pages-settings-overview", "Manage organization identity, access, and credentials."],
    ["pages-settings-members", "Review the roster, change roles, and invite teammates."],
    ["pages-account", "Manage your display name and password."],
    ["pages-superadmin-organizations", "Enter any organization as its owner."],
    ["pages-new-organization", "It becomes your active organization when it is created."],
    ["pages-onboarding", "Set up your workspace"],
    ["pages-login", "New to Acme?"],
    ["pages-signup", "Already have an account?"],
]);
const contentByStoryId = new Map([
    ["pages-projects-list--invalid-slug", "Keep the slug to 60 characters"],
    ["pages-time--invalid-minutes", "Enter whole minutes"],
]);
const shellPagePrefixes = [
    "pages-clients-",
    "pages-projects-",
    "pages-time",
    "pages-settings-",
    "pages-account",
    "pages-superadmin-",
];
// GitHub's ubuntu-latest runners have four vCPUs.
const concurrency = 4;
const browser = await chromium.launch();
const failures = [];
const queue = [...storyIds];

async function visit(id) {
    const page = await browser.newPage();
    const errors = [];
    try {
        await page.goto(`http://127.0.0.1:${address.port}/iframe.html?id=${id}&viewMode=story`, {
            waitUntil: "networkidle",
        });
        const played = contentByStoryId.get(id);
        if (played !== undefined) {
            // A play function is still typing once the network is idle.
            await page
                .waitForFunction((text) => document.body.textContent?.includes(text), played, {
                    timeout: 5000,
                })
                .catch(() => {});
        }
        const state = await page.evaluate(() => {
            const root = document.querySelector("#storybook-root");
            const rootHasContent = !!root && root.children.length > 0;
            const portalHasContent = Array.from(document.body.children).some(
                (element) =>
                    element !== root &&
                    !["SCRIPT", "STYLE", "LINK", "TEMPLATE"].includes(element.tagName) &&
                    element.children.length > 0,
            );
            return {
                rendered: rootHasContent || portalHasContent,
                renderedText: document.body.textContent ?? "",
                renderedShell: document.querySelector('[data-slot="sidebar"]') !== null,
                storybookError: document.body.classList.contains("sb-show-errordisplay"),
            };
        });
        if (!state.rendered) errors.push("rendered no content");
        if (state.storybookError) errors.push("Storybook displayed an error");
        if (played !== undefined && !state.renderedText.includes(played)) {
            errors.push(`missing played content: ${played}`);
        }
        if (id.endsWith("--populated") || id.endsWith("--empty")) {
            const expected = [...pageContentByStoryPrefix].find(([prefix]) =>
                id.startsWith(`${prefix}--`),
            )?.[1];
            if (expected !== undefined && !state.renderedText.includes(expected)) {
                errors.push(`missing page content: ${expected}`);
            }
            if (shellPagePrefixes.some((prefix) => id.startsWith(prefix)) && !state.renderedShell) {
                errors.push("rendered page without its application shell");
            }
        }
    } catch (error) {
        errors.push(String(error));
    }
    await page.close();
    console.log(`${errors.length === 0 ? "✓" : "✗"} ${id}`);
    if (errors.length > 0) failures.push({ id, errors });
}

async function drain() {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) await visit(id);
}

await Promise.all(Array.from({ length: concurrency }, drain));

await browser.close();
server.close();
for (const failure of failures) console.error(failure.id, failure.errors);
process.exit(failures.length === 0 ? 0 : 1);
