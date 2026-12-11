import { siteOrigin } from "@/lib/seo";

interface EventSchemaProps {
  name: string;
  description?: string;
  startDate: string;
  endDate?: string | null;
  url: string;
  imageUrl?: string | null;
}

export default function EventSchema({
  name,
  description,
  startDate,
  endDate,
  url,
  imageUrl,
}: EventSchemaProps) {
  const schema = {
    "@context": "https://schema.org",
    "@type": "Event",
    name,
    description,
    startDate,
    endDate: endDate || undefined,
    url,
    image: imageUrl ? [imageUrl] : undefined,
    organizer: {
      "@type": "Organization",
      name: "CosmoDex",
      url: siteOrigin,
    },
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, "\\u003c") }}
    />
  );
}
