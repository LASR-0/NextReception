import { Label, PageHeader, Text } from "@primer/react";
import { useFrame } from "./frame-context.js";

// The You page: who you're signed in as. Your away period and backup join
// it in brief 5's D3 (D109).
export function YouPage() {
  const { me } = useFrame();
  return (
    <>
      <PageHeader>
        <PageHeader.TitleArea>
          <PageHeader.Title as="h2">You</PageHeader.Title>
        </PageHeader.TitleArea>
      </PageHeader>
      <p>
        <Text>
          You're signed in as{" "}
          {me.name === null ? (
            <Text weight="semibold">{me.email}</Text>
          ) : (
            <>
              <Text weight="semibold">{me.name}</Text> ({me.email})
            </>
          )}
          .
        </Text>{" "}
        <Label variant={me.isAdmin ? "accent" : "secondary"}>
          {me.isAdmin ? "Admin" : "Staff"}
        </Label>
      </p>
    </>
  );
}
