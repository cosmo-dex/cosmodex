import { siteOrigin } from "@/lib/seo";
import React from "react";

interface CourseSchemaProps {
  name: string;
  description: string;
  providerName?: string;
  url: string;
}

export default function CourseSchema({
  name,
  description,
  providerName = "CosmoDex",
  url,
}: CourseSchemaProps) {
  const schema = {
    "@context": "https://schema.org",
    "@type": "Course",
    name,
    description,
    provider: {
      "@type": "Organization",
      name: providerName,
      url: siteOrigin,
    },
    url,
    hasCourseInstance: {
      "@type": "CourseInstance",
      courseMode: "Online",
    },
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
    />
  );
}
