import { NavigationContext, NavigationRouteContext } from 'expo-router/build/react-navigation/core';
import { useContext, useEffect, useState, type ReactNode } from 'react';

/** Longest a push takes; after it the content shows even without the event (no animation, a sheet). */
export const TRANSITION_FALLBACK_MS = 600;

/**
 * False while the screen slides in, then true. Charts and long lists wait for it: mounting them during the
 * slide made it stutter (their data comes back while the page is still moving), while the queries behind
 * them already run, so the wait for the router overlaps the animation. A screen that is not being pushed
 * (the first in its stack, or rendered without navigation, as in tests) is done at once.
 */
export function useTransitionDone(): boolean {
  const navigation = useContext(NavigationContext);
  const route = useContext(NavigationRouteContext);
  const [done, setDone] = useState(() => {
    if (!navigation || !route) return true;
    const routes = navigation.getState()?.routes ?? [];
    return routes.findIndex((r) => r.key === route.key) <= 0;
  });
  useEffect(() => {
    if (done || !navigation) return;
    const finish = () => setDone(true);
    const off = navigation.addListener('transitionEnd' as never, (e: { data?: { closing?: boolean } }) => {
      if (!e.data?.closing) finish();
    });
    const timer = setTimeout(finish, TRANSITION_FALLBACK_MS);
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [done, navigation]);
  return done;
}

/** Renders `children` once the screen has finished sliding in, `fallback` (a skeleton) until then. */
export function AfterTransition({ fallback = null, children }: { fallback?: ReactNode; children: ReactNode }) {
  return <>{useTransitionDone() ? children : fallback}</>;
}
