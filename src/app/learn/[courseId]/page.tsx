import type { Metadata } from "next";
import CoursePage from "@/app/learn/python/page";
import CourseSchema from "@/components/seo/CourseSchema";
import { publicPageMetadata, siteOrigin } from "@/lib/seo";

const htmlTitle = "HTML5 & Web Semantics for Beginners";
const htmlDescription = "Learn to structure accessible web pages with semantic HTML, links, media, forms, and tables. Put the lessons into practice by building a portfolio page.";

type Props = { params: Promise<{ courseId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { courseId } = await params;
  return courseId.toLowerCase() === "html"
    ? publicPageMetadata("/learn/html", htmlTitle, htmlDescription)
    : { title: "Course", alternates: { canonical: null }, openGraph: null, twitter: null, robots: { index: false } };
}

export default async function Page({ params }: Props) {
  const { courseId } = await params;

  return (
    <>
      {courseId.toLowerCase() === "html" && (
        <CourseSchema name={htmlTitle} description={htmlDescription} url={siteOrigin + "/learn/html"} />
      )}
      <CoursePage />
    </>
  );
}
