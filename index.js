/**
 * The app's entry: the router, and what runs with no screen at all.
 *
 * Android can start this JavaScript without opening the app. Nothing is
 * rendered then, so no file under `src/app` is ever loaded, and a task defined
 * only through one of them does not exist. Anything that runs in the background
 * is imported HERE.
 *
 * The router goes first: it sets up the runtime the rest relies on.
 */
import 'expo-router/entry';

import './src/lib/background-backup';
import './src/state/bank-background';
