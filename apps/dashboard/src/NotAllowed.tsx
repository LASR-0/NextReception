import { PageHeader, Text } from "@primer/react";
import { Link } from "react-router";

// A page the signed-in person can't use (D112), opened by its address: it
// says so and shows nothing else. The API refuses its routes to them
// anyway (D69, D96); this only saves them a page of errors.
export function NotAllowed() {
  return (
    <>
      <PageHeader>
        <PageHeader.TitleArea>
          <PageHeader.Title as="h2">You can't use this page</PageHeader.Title>
        </PageHeader.TitleArea>
      </PageHeader>
      <p>
        <Text>
          It's for admins. If you need it, ask one of them.{" "}
          <Link to="/">Go to the start</Link>.
        </Text>
      </p>
    </>
  );
}
