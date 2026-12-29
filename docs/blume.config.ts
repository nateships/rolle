import { defineConfig } from "blume";
import { script, vercel } from "blume/analytics";
import { filesystem, githubReleases } from "blume/sources";

export default defineConfig({
  title: "rolle",
  description: "Assume any role, any cloud. Short-lived AWS, Azure, and Google Cloud credentials for your tools, without a secret on disk.",
  // The wordmark is artwork, never typed: the lockup carries the mark and the word.
  logo: { image: { dark: "/logo-dark.svg", light: "/logo-light.svg", alt: "rolle" }, text: "", href: "/" },
  basePath: "/docs",
  content: {
    sources: [
      filesystem({ root: "content" }),
      // Every GitHub release becomes an entry on /changelog and in its RSS
      // feed. release-please writes the release notes, so nothing is typed twice.
      githubReleases({ prefix: "changelog", owner: "nateships", repo: "rolle" }),
    ],
  },
  github: { owner: "nateships", repo: "rolle", branch: "main", dir: "docs" },
  navigation: {
    // Tabs scope the sidebar: the release entries stay off the docs pages.
    tabs: [
      { label: "Docs", path: "/" },
      { label: "Changelog", path: "/changelog", href: "/changelog" },
    ],
    actions: [{ href: "https://github.com/nateships/rolle/releases", label: "Download" }],
  },
  theme: { accent: "#00CE78", radius: "md", mode: "system" },
  agents: { llmsTxt: true },
  analytics: [
    vercel(),
    // Vercel Speed Insights: Core Web Vitals per page. Vercel serves the
    // script from our own domain once Speed Insights is on for the project.
    script({ src: "/_vercel/speed-insights/script.js", strategy: "defer" }),
  ],
  seo: {
    x: { handle: "@nateships_" },
    og: { logo: "/mark.svg", palette: { background: "#101114", foreground: "#F4F0E8", muted: "#B4B8C0" } },
  },
  // A static build: vercel.json runs it with no framework preset.
  deployment: { site: "https://rolle.nateships.dev" },
});
