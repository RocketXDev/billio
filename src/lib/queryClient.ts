import { QueryClient } from "@tanstack/react-query";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000,   // 5 min — data is fresh, skip background refetch
      // A day: unused data stays (and is saved on the device for offline use,
      // lib/offline.ts) instead of being dropped 10 minutes after leaving a page.
      gcTime: 24 * 60 * 60 * 1000,
      retry: 1,
      refetchOnWindowFocus: false, // avoid surprise refetches when switching tabs
    },
  },
});
