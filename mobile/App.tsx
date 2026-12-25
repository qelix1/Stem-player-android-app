import React, { useState } from "react";
import { Platform, SafeAreaView, StyleSheet } from "react-native";
import { StatusBar } from "expo-status-bar";

import { getDefaultApiBaseUrl } from "./src/api/client";
import { PlayerScreen } from "./src/screens/PlayerScreen";
import { CompletedJobPayload, UploadScreen } from "./src/screens/UploadScreen";

export default function App() {
  const [apiUrl, setApiUrl] = useState<string>(() =>
    getDefaultApiBaseUrl(Platform.OS)
  );
  const [activeJob, setActiveJob] = useState<CompletedJobPayload | null>(null);

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style="light" />
      {activeJob ? (
        <PlayerScreen
          trackName={activeJob.trackName}
          stems={activeJob.stems}
          onBack={() => setActiveJob(null)}
        />
      ) : (
        <UploadScreen
          apiUrl={apiUrl}
          onApiUrlChange={setApiUrl}
          onJobDone={setActiveJob}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#111318",
  },
});
