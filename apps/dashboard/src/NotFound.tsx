import { PageHeader, Text } from "@primer/react";
import { Link } from "react-router";

// An address with no page.
export function NotFound() {
  return (
    <>
      <PageHeader>
        <PageHeader.TitleArea>
          <PageHeader.Title as="h2">There's no page here</PageHeader.Title>
        </PageHeader.TitleArea>
      </PageHeader>
      <p>
        <Text>
          The address may be mistyped, or the page may have moved.{" "}
          <Link to="/">Go to the start</Link>.
        </Text>
      </p>
    </>
  );
}
