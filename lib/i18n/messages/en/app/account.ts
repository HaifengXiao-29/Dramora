/**
 * English copy: `app.account` — sign-in, sign-up and password pages, and the Settings page (review item R-14, phase 2).
 * Messages the server sends back (an action's message, field errors) and the
 * notices (lib/notices.ts) are not here: they are rendered as they arrive.
 */
export const account = {
  /** Form fields shared by the sign-in, sign-up, password and profile forms. */
  fields: {
    email: "Email",
    password: "Password",
    /** Under a new password ({count}: the minimum length, lib/validation/auth.ts). */
    passwordHint: "At least {count} characters.",
  },
  /** The sign-in page's title and button, and the links to it. */
  signIn: "Sign in",
  /** Sign-out buttons (Settings, the user menu). */
  signOut: "Sign out",
  signingOut: "Signing out…",
  login: {
    heading: "Welcome back",
    description: "Sign in to continue to your projects.",
    /** /auth/callback couldn't confirm the address (`?error=confirmation_failed`). */
    confirmationFailed: "That confirmation link is invalid or has expired. Please sign in or sign up again.",
    forgotPassword: "Forgot password?",
    submitting: "Signing in…",
    footer: "Don't have an account? <link>Sign up</link>",
  },
  signup: {
    /** The page's title and heading. */
    title: "Create your account",
    description: "Start organizing your short-drama projects.",
    submit: "Create account",
    submitting: "Creating account…",
    footer: "Already have an account? <link>Sign in</link>",
  },
  forgotPassword: {
    /** The page's title and heading. */
    title: "Reset your password",
    description: "Enter the email you signed up with and we'll send you a link to choose a new password.",
    footer: "Remembered it? <link>Sign in</link>",
    /** Arrived from a reset link that couldn't be used (`?error=link_expired`). */
    linkExpired:
      "That password reset link is invalid or has expired, or it was opened in a different browser. Request a new one below.",
    submit: "Send reset link",
    submitting: "Sending link…",
    /** Under the account-neutral confirmation. */
    sendAnother: "Send another link",
  },
  resetPassword: {
    /** The page's title and heading. */
    title: "Choose a new password",
    unavailable: "Password reset is unavailable right now.",
    backToSignIn: "Back to sign in",
    descriptionWithEmail: "Set a new password for {email}.",
    description: "Set a new password for your account.",
    /** The only way out besides a new password: Cancel signs this browser out. */
    cancel: "Not now? <button>Cancel and sign out</button>",
    requestNewLink: "Request a new reset link",
    newPassword: "New password",
    confirmPassword: "Confirm new password",
    submit: "Save new password",
    submitting: "Saving…",
  },
  /** Shown when Supabase isn't configured (components/auth/notice.tsx). */
  notConfigured: {
    title: "Authentication is not configured",
    message: "Sign-in is temporarily unavailable. Please try again later.",
    /** Development only ({url}, {key}: environment variable names; {file}: the env file). */
    devHint:
      "Set <code>{url}</code> and <code>{key}</code> in <code>{file}</code>, then restart the dev server. See README → Supabase Setup.",
  },
  settings: {
    /** The page's title and heading. */
    title: "Settings",
    description: "Manage your profile and account.",
    profile: {
      title: "Profile",
      description: "How you appear in the app.",
    },
    account: {
      title: "Account",
      /** {date}: the profile's creation date. */
      memberSince: "Member since <time>{date}</time>.",
      /** No profile row: only the session is known. */
      session: "Your sign-in session.",
      /** <email>: the account's address (rendered from the session, never through the template). */
      resetWithEmail: "Change your password with a reset link sent to <email>{email}</email>.",
      reset: "Change your password with a reset link sent to your email.",
      resetButton: "Reset password",
      /** logout() signs out globally (every session of this account), not just this browser. */
      signOutWithEmail: "Sign out of <email>{email}</email> on all your devices.",
      signOut: "Sign out of your account on all your devices.",
    },
    preferences: {
      title: "Preferences",
      badge: "Coming soon",
      description: "Notification, appearance and default project settings will appear here.",
    },
  },
  profileForm: {
    displayName: "Display name",
    displayNamePlaceholder: "How should we greet you?",
    displayNameHint: "Shown in the app. Leave blank to use your email address.",
    emailHint: "Your sign-in email can't be changed here.",
    submit: "Save changes",
    submitting: "Saving…",
    /** Toasts when the action's answer carries no message of its own. */
    updated: "Profile updated.",
    updateFailed: "Could not update your profile.",
  },
};
