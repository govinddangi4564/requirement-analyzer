import { createContext, useContext, useEffect, useState } from "react";
import { getFeatureFlags } from "../api.js";

const FeatureFlagsContext = createContext({
  flags: {},
  loaded: false,
  isEnabled: () => true,
});

export function FeatureFlagsProvider({ children }) {
  const [flags, setFlags] = useState({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getFeatureFlags()
      .then((data) => {
        if (!cancelled && data?.flags && typeof data.flags === "object") {
          setFlags(data.flags);
        }
      })
      .catch(() => {
        // Keep safe defaults on transient failure; server still enforces every route flag.
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const isEnabled = (flagName) => {
    if (!loaded) return true;
    if (Object.prototype.hasOwnProperty.call(flags, flagName)) {
      return Boolean(flags[flagName]);
    }
    return true;
  };

  return (
    <FeatureFlagsContext.Provider value={{ flags, loaded, isEnabled }}>
      {children}
    </FeatureFlagsContext.Provider>
  );
}

export function useFeatureFlags() {
  return useContext(FeatureFlagsContext);
}
