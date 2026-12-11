import { Banner, Label, PageHeader, Spinner, Text } from "@primer/react";
import { useFrame } from "./frame-context.js";

// The You page: who you're signed in as. Your away period and backup join
// it in brief 5's D3 (D109).
export function YouPage() {
  return (
    <>
      <PageHeader>
        <PageHeader.TitleArea>
          <PageHeader.Title as="h2">You</PageHeader.Title>
        </PageHeader.TitleArea>
      </PageHeader>
      <SignedInAs />
    </>
  );
}

function SignedInAs() {
  const { me } = useFrame();

  if (me === "loading") {
    return <Spinner size="medium" srText="Checking who you're signed in as" />;
  }

  switch (me.state) {
    case "ok":
      return (
        <p>
          <Text>
            You're signed in as{" "}
            {me.data.name === null ? (
              <Text weight="semibold">{me.data.email}</Text>
            ) : (
              <>
                <Text weight="semibold">{me.data.name}</Text> ({me.data.email})
              </>
            )}
            .
          </Text>{" "}
          <Label variant={me.data.isAdmin ? "accent" : "secondary"}>
            {me.data.isAdmin ? "Admin" : "Staff"}
          </Label>
        </p>
      );
    case "signed-out":
      return (
        <Banner
          variant="warning"
          title="You're signed out"
          description="Your sign-in has ended. Reload the page to sign in again."
          primaryAction={
            <Banner.PrimaryAction
              onClick={() => {
                window.location.reload();
              }}
            >
              Reload
            </Banner.PrimaryAction>
          }
        />
      );
    case "unavailable":
      return (
        <Banner
          variant="critical"
          title="We couldn't reach the server"
          description="Check your connection, then reload the page. If it keeps happening, tell an admin."
        />
      );
  }
}
