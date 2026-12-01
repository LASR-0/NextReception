import {
  Banner,
  Heading,
  Label,
  PageHeader,
  PageLayout,
  Spinner,
  Text,
} from "@primer/react";
import { useEffect, useState } from "react";
import { type MeResult, fetchMe } from "./api.js";

// The dashboard shell: the app frame and who you're signed in as. Pages
// (people, visits, sites) arrive in later work packages and briefs. The
// organisation's name and logo replace the plain heading in C7.
export function App() {
  const [me, setMe] = useState<MeResult | "loading">("loading");

  useEffect(() => {
    const controller = new AbortController();
    fetchMe(controller.signal).then(setMe, () => {
      // Aborted because the component unmounted: nothing to show.
    });
    return () => {
      controller.abort();
    };
  }, []);

  return (
    <PageLayout>
      <PageLayout.Header>
        <Heading as="h1" variant="small">
          Reception
        </Heading>
      </PageLayout.Header>
      <PageLayout.Content>
        <PageHeader>
          <PageHeader.TitleArea>
            <PageHeader.Title as="h2">Your account</PageHeader.Title>
          </PageHeader.TitleArea>
        </PageHeader>
        <Account me={me} />
      </PageLayout.Content>
    </PageLayout>
  );
}

function Account({ me }: { me: MeResult | "loading" }) {
  if (me === "loading") {
    return <Spinner size="medium" srText="Checking who you're signed in as" />;
  }

  switch (me.state) {
    case "signed-in":
      return (
        <p>
          <Text>
            You're signed in as{" "}
            {me.me.name === null ? (
              <Text weight="semibold">{me.me.email}</Text>
            ) : (
              <>
                <Text weight="semibold">{me.me.name}</Text> ({me.me.email})
              </>
            )}
            .
          </Text>{" "}
          <Label variant={me.me.isAdmin ? "accent" : "secondary"}>
            {me.me.isAdmin ? "Admin" : "Staff"}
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
