import type { MetadataRoute } from "next";
import { getAllBlogs } from "@/lib/blogs";
import { siteOrigin } from "@/lib/seo";

const publicPaths = [
  "/", "/learn", "/learn/python", "/learn/html", "/battle", "/leaderboard", "/events", "/blog", "/support",
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const posts = await getAllBlogs();

  return [
    ...publicPaths.map((path) => ({ url: new URL(path, siteOrigin).href })),
    ...posts.map((post) => ({
      url: new URL("/blog/" + encodeURIComponent(post.slug), siteOrigin).href,
      lastModified: new Date(post.updatedAt || post.publishedAt),
    })),
  ];
}
