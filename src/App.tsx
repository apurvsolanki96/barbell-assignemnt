import React, { useEffect, useState } from 'react';
import { signOut as firebaseSignOut } from 'firebase/auth';
import { DashboardWorkspace } from './components/DashboardWorkspace.tsx';
import { LandingPage } from './components/LandingPage.tsx';
import { OfflineIndicator } from './components/PWAInstallBanner.tsx';
import {
  apiClient,
  registerUnauthorizedHandler,
  setAuthToken,
  type UserProfile,
} from './lib/apiClient.ts';
import { auth } from './lib/firebase.ts';

export default function App() {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  useEffect(() => {
    registerUnauthorizedHandler(() => {
      setProfile(null);
      setSessionNotice(
        'Your verified session expired. Sign in again—your server-side analyses remain preserved.'
      );
    });
  }, []);

  async function handleSignOut() {
    try {
      await apiClient.logout();
    } catch {
      // Ignore network errors during logout cleanup
    }
    try {
      await firebaseSignOut(auth);
    } catch {
      // Ignore if not signed in via Firebase
    }
    setAuthToken(null);
    setProfile(null);
    setSessionNotice('You have been signed out.');
  }

  return (
    <>
      {!profile ? (
        <LandingPage
          sessionNotice={sessionNotice}
          onAuthenticated={(verifiedProfile) => {
            setSessionNotice(null);
            setProfile(verifiedProfile);
          }}
        />
      ) : (
        <DashboardWorkspace profile={profile} onSignOut={handleSignOut} />
      )}
      <OfflineIndicator />
    </>
  );
}
