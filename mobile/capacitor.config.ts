import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.boblost.chatbot',
  appName: 'BobLost Chatbot',
  webDir: '../artifacts/boblost-admin/dist/public',
  loggingBehavior: 'none',
  server: {
    androidScheme: 'https',
  },
};

export default config;
