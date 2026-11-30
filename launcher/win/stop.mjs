// "Stop Library.exe": stop the library safely (every saved change is already on disk).
import { health, stopServer, message } from './common.mjs';
const TITLE = 'Apple Springs Library';
if (!(await health())) { message('info', TITLE, 'The library is not running.'); process.exit(0); }
if (await stopServer()) message('info', TITLE, 'The library has been stopped. Click the Apple Springs Library icon to start it again.');
else message('error', TITLE, 'The library could not be stopped. Restart the computer to stop it.');
process.exit(0);
