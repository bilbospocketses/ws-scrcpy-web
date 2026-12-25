/**
 * The server closed a running shell because its terminal has failed, or could not start it
 * because adb is stopped. The reason of the close is text for the user, and the shell window
 * shows it. A shell that ended by itself has another code, 1000 or 4500 by its exit code, and
 * the window shows nothing for it.
 */
export const SHELL_FAILED = 4501;
