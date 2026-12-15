// Leaving the dashboard for another page load, in one place, so the
// tests can stand in for it.
export const browser = {
  go(url: string) {
    window.location.assign(url);
  },
};
