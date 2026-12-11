# Changelog

## 0.38.0 — Not on a shelf
- **New page: Collection → Not on a shelf.** Every book that's been scanned in but isn't on a shelf or in a cabinet,
  in one list — newest first, **split into a section for each genre**, with a button per genre at the top
  (“Fantasy (3)”) to show only that one, a search box, and *Added today / this week*.
- **Put them away from there:** each book has a button for the shelf its genre goes on and the cabinet for it
  (“Put on Shelf 1”, “Put in Cabinet 1”). Or tick books — or a whole genre with **Tick all Fantasy** — choose a shelf
  or cabinet, and **Put the ticked books there**. Books leave the list as they're put away.
- *Shelves & locations* shows how many books aren't on a shelf, with a link; Quick add → Sort a donation links to it.

## 0.37.2 — Sort a donation into cabinets
- **Quick add → Sort a donation → “Sort into: Shelves / Cabinets”.** With **Cabinets**, every scanned book shows its
  genre and **Put it in Cabinet 1**: the cabinet with its genre ticked, else a cabinet with no genres ticked (such as a
  Misc. cabinet). Regular shelves are skipped, even ones with room. “Put each book in its cabinet automatically” skips
  the click, and the running count says where each went (“Put in: Cabinet 1 4 · Misc. 2”).
- **Shelves** (the default) works as before: a shelf for the book's genre, and a cabinet only when that shelf is full.
- The choice is remembered on that computer.

## 0.37.1 — Fill a cabinet
- **Quick add → Fill a shelf → “What are you filling? A shelf / A cabinet”.** Choose **A cabinet** to fill storage
  cabinets one at a time the same way as shelves: only cabinets are listed, each scanned book goes into the cabinet shown,
  **Done with this cabinet → Cabinet 2** moves on, and **New cabinet…** adds one already marked as a storage cabinet
  (suggested name Cabinet 1, Cabinet 2, …). The choice is remembered on that computer.
- Filling shelves no longer lists the cabinets, so a cabinet can't be picked by mistake.
- Messages say “in Cabinet 1” rather than “on Cabinet 1”.
- Fixed: the suggested name for the next shelf could change the last letter of a name (“Back cabinet” → “Back cabineu”);
  only a lone letter such as “Shelf B” → “Shelf C” is counted on now.

## 0.37.0 — Title search that copes with slow book services, and a Network check
- **Why title searches failed:** the online book services, not the school network. Open Library often takes 2–15
  seconds to answer and sometimes drops a request; the app gave up after 8 seconds. Google Books answers "too many
  requests" when it's used without an API key.
- **Title search waits longer and tries twice:** up to 15 seconds for Open Library, with a second try after 5 seconds
  (or right away if the first is dropped) — whichever answers first is used.
- **Apple Books is a third source** for English and all-language searches: fast and reliable, so the title, author, year
  and cover can still be filled in when Open Library is down (it lists no ISBN).
- **Google Books is skipped for 10 minutes** after it says "too many requests", instead of being asked every time.
- **Honest messages:** "The online book services are busy or slow right now — your internet connection is working" when
  a service answered, and "couldn't reach the online book services" only when nothing did. If Open Library didn't answer
  but others did, the results say they may be incomplete. A slow search says "Still searching…" after 5 seconds, and a
  newer search can't be replaced by an older, slower answer.
- **New: Administration → Network check** (also linked from System status and from a failed search): tests this device →
  library computer, internet names (DNS), and each book service, showing Working / Slow / Busy / Can't reach with plain
  advice (such as which sites to ask IT to allow), plus the last book-service requests and how long they took.

## 0.36.1 — Copies listed in number order
- **Copies are listed by number** — AS0001, AS0002, AS0003 … — on All copies, a book's page, shelves and Quick add
  (before, they were listed in the order they were added, so a copy moved into a gap showed up at the end).
  AS10000 comes after AS9999.
- Quick add's **Undo** and **Print labels for these** follow each copy itself, so they stay right even if the copy's
  number was tidied since it was scanned.

## 0.36.0 — Copy numbers match the number of copies
- **New copies take the lowest unused number**, so a number left by an Undo in Quick add or a deleted book is used
  again and the highest copy number keeps matching the number of copies.
- **On the first start of this version**, gaps left earlier are closed once: the highest-numbered copies move into the
  unused numbers (e.g. AS0100 → AS0017). It's in the start-up log and the Audit log (copies.renumbered).
- **Printed labels are protected:** once a copy's label sheet is made, its number never moves, and if that copy is
  removed its number is never given to another book.
- **All copies → “Tidy up the numbers now”** does the same tidy any time it's needed.

## 0.35.5 — Why copy numbers run ahead of the count
- **All copies** explains it when the highest copy number (e.g. AS0101) is more than the number of copies (e.g. 99):
  how many numbers were given out, how many copies are in the library, how many are withdrawn, and each unused
  number with why — **Undo in Quick add**, a deleted or erased book — with when and by whom. Numbers are never reused,
  so an old label can never point at the wrong book.

## 0.35.4 — Reads the printed ISBN; ignores the small barcode
- **The camera only uses the big barcodes.** The small add-on barcode to the right of a store barcode is ignored, so
  it can't throw scans off any more.
- **Store barcode only? The printed ISBN is read.** In Quick add, when the camera finds only a store barcode, the app
  reads the ISBN printed on the book (“ISBN 0-671-72023-6”) from the camera picture first — many paperbacks share one
  store barcode, but the ISBN says exactly which book it is.
- **Much better at reading printed ISBNs:** it finds the barcode, then zooms in on the strip around it (tried at a few
  sizes and straightened a few degrees each way when the phone is held crooked). Only an ISBN whose check digit is
  right is used. Both old 10-digit ISBNs and new 13-digit ones (978/979, with or without “ISBN-13:” / “ISBN-10:”).
- Phone photos stored sideways (as iPhones do) are turned upright before reading.

## 0.35.3 — Camera picks the ISBN barcode over the store barcode
- When a book's **store barcode** (UPC) and its **ISBN barcode** are both in the camera's view, the **ISBN is always
  used** — before, the longer store barcode often won.
- When the camera sees only the store barcode, it waits about 2 seconds for the ISBN barcode above or below it
  (“Found the store barcode — looking for the ISBN barcode near it…”). Books that only have a store barcode are still
  scanned after the wait.
- A book's store barcode and ISBN barcode count as the same book: moving the phone between them no longer scans
  the book again.

## 0.35.2 — Erase all books starts copy numbers over
- After **Erase all books**, copy numbers start again at **AS0001** — a complete start over. (A copy kept only because
  a fine or payment points at it gives up its number, so the number can be used again; the fine stays.)
- Deleting a single book still never reuses its copy numbers.

## 0.35.1 — Erase all books
- **Erase all books** starts the catalog over (e.g. after testing): every book and copy is erased, including
  checked-out copies and their holds; students, staff, shelves and settings stay. A verified **backup is made first**
  (nothing is erased if the backup can't be checked) so it can be undone from Backups.
- **It has its own erase password**, set by an administrator (Settings → Erase all books) and separate from everyone's
  sign-in, so it can be given out. Anyone who can edit the catalog and knows it can erase — from Settings or the link
  at the bottom of the Catalog — after typing **ERASE ALL BOOKS**. The password is stored scrambled and never shown.

## 0.35.0 — Full shelves and storage cabinets
- **Mark a shelf full** (Shelves & locations → **Mark full** / **Not full any more**, or a checkbox in the shelf's
  settings), and **add storage cabinets** (a shelf with **This is a storage cabinet** ticked; genres optional).
- **Sort a donation:** a book whose shelf is full says “Shelf 3 is full — put it in Cabinet B”, with **Put it in
  Cabinet B** (or automatically). A cabinet for the book's genre is chosen first, then one for any genre; full ones are
  skipped. A book whose genre has no shelf at all also goes to a cabinet. If no cabinet has room, it says so.
- Fill a shelf warns when the shelf you're filling is marked full; shelf pickers show “(full)” and “(storage)”.
- **Students** see a stored book as “In storage — ask the librarian” instead of a cabinet name.

## 0.34.4 — Quick add on phones; Android camera focus
- **Fixed: one book could be added 3 times in Quick add.** The camera (“keeps scanning”) re-read a barcode every few
  seconds while it stayed in view, and each repeat asked “Already in the library?” with only add/move buttons. Now a
  barcode counts again only after it has left the camera's view (put the book down, pick up the next copy), and a book
  scanned again while its question is waiting just points at that question.
- **Simpler “Already in the library” question:** “You already have 1 copy. Add this one as another copy?” —
  **Add as a copy** or **Cancel** (no more “It's AS0001 — move it here”). While filling a shelf, **Put ours on Shelf 3**
  shelves your one existing copy instead.
- **Quick add fits a phone:** the explanation folds into **How this works**, the replacement cost moves into
  **More options**, the camera picture is smaller, and the buttons are full-width and easy to tap.
- Removed a stray “null” that showed under the camera's Stop button.
- **The barcode camera now focuses on Android phones with several back cameras.** The browser often handed over the
  wide-angle camera, which can't focus up close; the scanner now switches to the main back camera and turns
  continuous autofocus on (also for “Take a picture” on computers).
- **Tap the picture to refocus**, and **Switch camera** cycles through the back cameras (the choice is remembered on
  that phone).

## 0.34.3 — Fix: library wouldn't open on Windows (applesprings-library.local)
- **0.34.2 broke the library's name on Windows:** its new “no IPv6 address” (NSEC) Bonjour answer made Windows decide
  that applesprings-library.local didn't exist, so Edge showed “Hmmm… can't reach this page”
  (DNS_PROBE_FINISHED_NXDOMAIN) and the library didn't open. The name is answered exactly as in 0.34.1 again
  (IPv4 only), and a test makes sure the NSEC answer can't come back.
- Kept from 0.34.2: compressed pages (faster on phones) and the phone setup page help.

## 0.34.2 — Faster on iPhones; phone setup help
- ~~iPhones no longer wait when looking up applesprings-library.local~~ (an NSEC Bonjour answer) — **withdrawn in
  0.34.3: it broke the name on Windows.**
- **Pages are sent compressed** (the main app script 228 KB → 65 KB), so they load faster over phones' Wi-Fi.
- **Phone setup page:** names the certificate switch exactly as the certificate is called (it showed today's school
  name, which can differ), warns when the library computer's address has changed, and has a **Still stuck?** section
  (iPhone's Certificate Trust Settings switch, an old certificate, and a **Try opening the staff sign-in anyway** link).

## 0.34.1 — Donation tab has its own description
- In Quick add, the heading and the description at the top follow the tab: **Sort a donation** shows “Quick add: sort a
  donation” and explains sorting a donation; **Fill a shelf** shows the shelf-filling explanation. The donation box
  under the tabs no longer repeats it.

## 0.34.0 — Sort a donation
- **Quick add → Sort a donation.** Scan each book in a pile: it's added as usual, and you see its **genre** in big
  letters and the **shelf it goes on** (shelves whose genres include it; its main genre first, others listed), with
  **Put it on …** buttons. **Put each book on its shelf automatically** does it as you scan. A running count shows
  books per genre and per shelf. Books without a genre, or with no shelf set up for their genre, say so.
- A donated book you already have: donation mode only offers to add it as another copy (then shows where it goes).

## 0.33.0 — Yearly “move grades up” reminder
- **Every year from August 1st, the Dashboard on the library computer** reminds staff to move every student up a grade
  (and graduate the seniors) on the End of year page — **Open End of year**, **Remind me next week**, or **Already done
  this year**. It goes away by itself once grades have been moved up (any time since June 1st). It shows only on the
  library computer itself, to staff who can change grades — never on phones or Chromebooks.
- Installing this after August doesn't set it off right away: the first reminder is next August.

## 0.32.1 — Shared computers
- **The student catalog no longer remembers the grade choice** (or “Only show books for my grade”) on the computer —
  reloading the page or signing out starts fresh for the next student. Choices saved by 0.32.0 are removed.
- **Students are signed out after 15 minutes without use**, and when the browser closes (instead of staying signed in
  for up to 8 hours). The page says “You were signed out because nobody used this computer for 15 minutes.”

## 0.32.0 — Books for my grade
- **Student catalog: books for the reader's grade come first.** Signed-in students' grade comes from their account;
  anyone else picks **My grade** (6th–12th, remembered on that device). Books rated up to their age (grade + 5)
  are listed first, then older-rated ones, marked “16+ · for older readers”. Featured and New arrivals follow the same
  order.
- **Only show books for my grade** hides books rated older. Books without an age rating always show.
- Every book in the student catalog shows its age rating badge (12+, 16+…).

## 0.31.0 — Age ratings
- **Checkout asks “Are you sure?”** when a book is rated older than the student — the student's age comes from their
  grade (grade + 5: a 7th grader counts as 12, a senior as 17). The question names the book, its rating and the
  student's grade; **Check it out anyway** goes ahead (noted in the activity log), **Cancel** checks nothing out. In
  batch mode the list marks those books before you confirm. Not asked for staff or students without a grade.
- **Every book gets an age rating** like 12+, 15+ or 16+, filled in from the book services: the age the publisher
  states (“Ages 14 and up”, “Grades 9–12”), otherwise an estimate from how the book is sold — Apple Books first
  (teen books 12+, children's 8+, children's-and-teen 10+, adult-only 16+), then Google Books and Open Library;
  “mature” (Google) or erotica 18+. It shows on the book's page with where it came from, and on Add a book with the
  other details. A rating typed by staff is never overwritten.
- **Flagged books: books rated at or above your limit are flagged** (16+ to start; *What gets flagged → Age rating*,
  12+ to 18+ or off). Each flag shows the book's age rating and why.
- **Books already in the library** are looked up once more in the background (about 20 a minute, Apple's limit) so
  they get ratings too; “Fill in missing details online” fills in blank ratings as well.

## 0.30.0 — Graduating class
- **End of year → Move everyone up a grade** fills in **Graduated** for grade 12 (type it for any grade that is leaving).
  That class is archived in the same step and remembered by class year (“Class of 2027”). Graduates who still have a
  library book stay active — they can return it but not borrow more — and are archived by themselves when the last book
  comes back (checked after every return and when the library starts).
- **Students → Graduates** lists every graduating class (pick a class or see them all), with each graduate's last
  grade, library ID, books still out and whether they're archived or “still has books”. A graduate's page shows
  “Graduated — Class of …”. Graduates no longer appear among current students or in next year's grade promotion.
- Restoring a graduate makes them a current student again (for a mistake).

## 0.29.0 — Staff can borrow; students are only students; no “reason for change”
- **Check out → Students | Staff.** The Staff tab lists the people in Staff & roles (search by name, with how many books
  each has out). Pick one and scan as usual. Staff loan rules apply (the *Staff* borrowing category: 10 books, 21 days
  by default). Each staff member gets their own borrowing record the first time; it follows their name and never shows
  in the Students list or student search. The tab you used last is remembered on that computer.
- **Adding or editing a student has no Student/Staff choice** — everyone on the Students page is a student. Roster
  imports add everyone as a student too (a Category column is ignored).
- **Editing a student no longer asks for a reason.** Every change is still recorded in the activity log with who made it
  and when.

## 0.28.1 — Put a catalogued book on a shelf from its page
- **“Put on a shelf”** on every book's page puts its copies on a shelf — all of them, or tick which copies. Pick a shelf
  (its genres show underneath) or type a name to make a new shelf on the spot. The genre check runs as everywhere else:
  a **Wrong shelf?** warning with **Move them to …** / **They belong here**.
- A book in the catalog with no copies yet: the same button asks how many copies and adds them straight onto the shelf.

## 0.28.0 — More book details and covers; shelf genres
- **Apple Books is a third book service** (with Open Library and Google Books), free and without an account. It adds the
  publisher's description, genres and large, sharp cover art. Settings → *Also use Apple Books* turns it off.
- **Google Books' full record is read** too: longer descriptions, more specific categories (each part becomes a tag) and
  bigger cover links.
- **Every cover picture found is offered:** this edition's (Open Library), Apple Books', Google Books', and a picture of
  another edition of the same book as a last resort. Pick one on *Add a book* and on a book's page (**Look up details
  and covers online**, which replaces “Retry ISBN lookup”); each shows its size. Quick add takes the best one that
  downloads.
- **Flagged books → Missing details → “Fill in missing details online”** asks the book services about every listed book
  with an ISBN and fills in only what's blank — cover picture, author, genre, description, year, publisher, pages,
  tags and series. It runs in the background (about 20 books a minute), shows its progress, and can be stopped.
- **Shelf genres:** tick the genres that go on each shelf. A book of another genre put on that shelf (Quick add, moving
  a copy, or the copy's page) gets a **Wrong shelf?** warning naming the shelf it fits, with **Move it to …** and
  **It belongs here** buttons. *Shelves & locations* lists every book that may be on the wrong shelf, and each shelf
  shows its genres and how many may be misplaced. Quick add shows which genres the shelf you're filling is for.

## 0.27.0 — Students list
- **Students opens a list of every student** (A–Z by last name, 100 to a page), showing grade, library ID,
  username, school email and books out (with an *overdue* badge).
- **Search as you type:** matches any part of a name, library ID, username or school email; several words narrow
  it further (“jo smi”). A **Grade** picker (and *No grade*) and **Include archived** filter the list.
- Click anywhere on a row to open the student; **Back** returns to the same search, grade and page.
- Scanning a library card into the search box still opens that student straight away.

## 0.26.0 — Simpler student info
- **Student info is just:** first and last name, school student ID, category, grade, **school email** and username.
  The *consent form* (text-message consent), *parent/guardian contact email and phone* and *homeroom* sections are gone,
  and what was stored in them was cleared (the automatic backup made before the upgrade still has it).
- **The school email is used for everything:** overdue reminders, hold pickup notices and Google sign-in.
- **Text messages were removed** along with the phone numbers. Settings → Messaging is now *Off* or *Email to the
  student’s school email*.
- **Books still out (by grade):** the end-of-year report is grouped by grade, with a grade picker. Old “by homeroom”
  links open it.
- Library cards, the year-end archive, grade promotion, reminders and holds lists use grade instead of homeroom.
- Roster imports: the `Email` column is the school email; homeroom, parent/guardian, phone and consent columns are ignored.

## 0.25.1 — Withdrawn copies out of sight
- **All copies** no longer lists withdrawn copies (copies no longer in the library). A note says how many there are;
  choose “withdrawn” in the status filter to see them.
- **Undo in Quick add erases the mistaken scan** instead of keeping it as a withdrawn copy; if that scan added the
  book, the book goes too. (A copy that has been borrowed can't be undone, as before.) Leftovers from earlier undos are
  erased when the library starts.

## 0.25.0 — Student usernames and passwords, STU numbers
- **Students sign in with a username and password** instead of their library ID and a card code.
  - Staff type each student's **username** on the student's page (**Edit**) or in a *Username* column of the roster
    import. Usernames are unique and not case-sensitive.
  - Printing library cards gives each student with a username a **starting password**, printed on the card next to
    the username. Students can change it to their own (**My books → Change my password**, at least 6 characters);
    their other devices are signed out. Forgot it? Reprint the card for a new starting password.
  - The student's page shows the username and whether they still use the card password.
- **Library numbers look like STU00001** instead of B000001. Existing students were renumbered (B000123 → STU00123);
  cards printed with the old numbers still scan at checkout and in search.
- **English editions by default when finding a book online** (Search by title and cover photos on Add a book and Quick
  add): results are English editions with an English ISBN and cover. Tabs above the results switch to **Spanish
  (Español)** or **All languages**. (Before, a search could offer a Spanish or other foreign edition first.)
- **Delete book erases a book completely**: its copies, past checkouts, holds and reviews too, so nothing shows in All
  copies, reports or students' history. Fines and payments stay on students' balances without the book's name. Books
  deleted with 0.23/0.24 (which only hid them) are erased when the library starts.
- **Flagged books → Missing details**: books without a cover, author, genre, description or year, with **Fix it** and
  **Looks fine**. Books leave the list once complete.
- **← Back** on pages one level down (a report, a book, a copy, a student, a series, an inventory count): back to the
  page you came from, or its parent page (the library's own window has no browser back button).
- Fixed: a search window left open stayed on top when moving to another page.

## 0.24.0 — Search by title
- **Search by title** when the ISBN won't scan and a photo doesn't work: type the title (and author if you know it)
  and pick the book. On **Add a book** (your library + online; picking an online book fills in every detail),
  **Quick add** (added onto the shelf you're filling, like a scan) and **Check out** / **Return** (finds it in your
  library and carries on as if scanned).
- Library search now also finds very short titles like “It” or “Up”.

## 0.23.0 — Delete a book
- **Delete book** button on every book's page (for staff who can edit the catalog and manage copies). It explains what
  will happen before anything changes:
  - a book that was never used (no checkouts, holds, fees, reviews or inventory counts — e.g. added by mistake) is
    deleted completely, with its copies and cover picture;
  - a book with history is removed from the catalog, student catalog and searches: holds cancelled, copies withdrawn,
    history kept so reports stay right;
  - a book with a copy checked out can't be deleted until it's returned (the copies are listed).
- Every delete is in the audit log, with the optional reason.

## 0.22.1 — Add a book: no more stray lines
- Fixed: the hidden file picker behind **Take a photo of the cover** (and **Add cover photo** on a book's page, and the
  camera photo buttons) stuck out from the left edge of the page as dark lines, and clicking them opened a file chooser
  that jumped to the corner. Only the button shows now; clicking it opens the photo/file chooser as intended, and
  keyboard users see the button outlined.
- The same hidden style is now used for screen-reader-only text, so long announcements can't peek in from the left either.

## 0.22.0 — A real name in the address bar
- **Type just `applesprings-library.local`** on any computer, phone or tablet on the same network to open the library:
  no `:3000`, no numbers. The library also answers on the standard web port and passes visitors on to itself. (Windows:
  works without setup. Linux: needs a one-time command, see Install & network; otherwise the `:3000` address is used.)
- **Pages opened from a QR code switch to the name by themselves** (e.g. `http://10.3.202.158:3000/welcome` becomes
  `http://applesprings-library.local:3000/welcome`) on devices that can use it. The QR codes keep the number address so
  they still work on the few Android phones that can't use `.local` names; those simply stay on the number.
- The Chromebook QR code opens the student catalog by name in the same way.
- The Connect pages and posters show the short address when it is running.
- **“Borrowers” are now called “Students”** everywhere on screen: the menu, the Students page, Check out (“Choose the
  student”), holds, reports, imports, end of year, settings (“Student categories”), messages and the guides. Permission
  descriptions in Staff & roles say “students” too. Page addresses and saved data are unchanged.

## 0.21.3 — Staff laptops (Windows and Mac)
- The staff setup page now has **Windows** and **Mac** steps, opened automatically on those computers (it only had
  iPhone and Android before, so a Windows laptop kept asking for the certificate). The Windows steps make sure the
  certificate goes into **Trusted Root Certification Authorities**: Windows' “Automatically select” puts it in the
  wrong place.
- Tested for real: with the library certificate installed as a trusted root, Chrome accepts the library's secure
  address and the setup page opens the staff sign-in by itself; without it, Chrome refuses, as on your ThinkPad.

## 0.21.2 — Student Chromebooks get their own menu item
- **Connect student Chromebooks** is now its own item in the left menu (under Administration), with its own page:
  the address to type, the QR code and the Chromebook poster. **Connect a phone** is back to phones only.
- Turning access on or off is still one switch, shared by phones and Chromebooks; both pages have it.

## 0.21.1 — Chromebooks are for students
- The Chromebook QR code and address now open the **student catalog straight away**: no “Student or staff?” question,
  nothing to install. The Chromebook poster and the Connect page say the same.
- The staff Chromebook setup was removed (staff don't use the Chromebooks). The staff setup page is for phones again.
- A Chromebook poster printed from 0.21.0 still works: its address now goes to the student catalog.

## 0.21.0 — Chromebooks
- **Connect phones & Chromebooks** (was “Connect a phone”) now has two sections: **📱 Phones & tablets** and
  **💻 Chromebooks**, each with its own QR code and its own printable poster.
- **Chromebooks:** the section shows the address to type in Chrome (with the number address as a backup) and a QR code
  for the Chromebook's Camera app. It opens “Student or staff?” for Chromebooks.
  - Students: the catalog opens straight away, with nothing to install. Bookmark tip included.
  - Staff: a one-time **Chromebook** setup with the right steps (import the library certificate in *Manage
    certificates*), and a note for school-managed Chromebooks. The setup page also recognises a Chromebook when the
    address is typed instead of scanned. Once the certificate is trusted, it opens the staff sign-in by itself.
- “I'm a student” now checks the library's addresses all at once, so it opens within 4 seconds even on networks that
  block `.local` names (it could take about 12 before).
- Tested: both QR codes (on screen and on the Chromebook poster) are read back with a QR decoder and lead to the right
  pages, and the student and staff paths were run in a browser that identifies as a Chromebook.

## 0.20.0 — Fill shelves in Quick add
- **Shelves are now for books, not genres.** In **Quick add**, pick the shelf you're filling (or add one), scan every
  book on it, then click **Done with this shelf** to move on to the next shelf (or a new one, with the next name
  suggested: “Shelf 1” → “Shelf 2”). A big panel shows the shelf and how many books you've scanned onto it. The shelf is
  remembered on that computer.
- **A book already in the library is never added twice by accident.** Quick add lists its copies and asks: **move it
  here** (the copy in your hand goes on this shelf) or **it's another copy — add it**. A book with no copies yet just
  gets its first one.
- **Shelves & locations** now lists your shelves with their book counts; click one to see its books. Rename or delete a
  shelf (its books stay in the library, just not on a shelf). The genre-to-shelf section is gone; nothing had been
  assigned yet, so nothing changed for your books.
- Adding copies on a book's page, adding a book, and editing a copy now use a **Shelf** list. A copy can still have an
  **Other location** (e.g. “Display case”) when it isn't on a shelf. A typed or imported location that is exactly a
  shelf's name goes on that shelf.
- **Inventory → One shelf** counts a single shelf.
- Full-size downloads again (as 0.19.1).

## 0.19.2 — Smaller download
- **Smaller downloads:** about 80 MB for Windows (was 109 MB) and 98 MB for Linux (was 111 MB), so they download more
  reliably. Only files the library never uses were removed (graphics-card add-ons, browser-only copies, build sources).
  Every feature was re-tested in the finished packages: database, labels and barcodes, PDFs, both photo readers.
- The “update is incomplete” message no longer quotes an out-of-date download size.

## 0.19.1 — Phone layout touch-ups
- **No more sideways scrolling on phones.** Every staff page, pop-up and the student catalog were measured at phone
  widths (320, 375 and 414 pixels) and now fit the screen.
- On phones, tables (catalog results, copies, loans, reports, audit log, staff accounts…) show each row as a small card:
  the title or name on top, then “Column: value” lines, with empty values left out. Computers keep the normal tables.
- The phone menu is grouped (Daily work, Collection, Office, Administration) with two columns of large buttons that
  are easy to tap; the page you're on is highlighted.
- Dashboard numbers sit two per row on phones; the book page puts its details under the cover; details lists stack
  (label above value); long badges and words wrap instead of pushing the page wider.
- A new automated test checks phone width on the main pages, so this can't quietly come back.

## 0.19.0 — Shelves & locations
- **Collection → Shelves & locations:** add the shelves in your library (a name and optional notes), then choose which
  shelf each genre goes on. Nothing is assigned yet: every genre starts as “Not assigned yet”.
- Every copy of a book in that genre then shows that shelf: on the book’s page (“Shelf C (by genre)”), on the copy’s
  page, in All copies (and its search), in the student catalog and printed directory, in reports, in inventory
  (“shelf starting with…” and the checklist) and when sorting the catalog by shelf.
- Move a genre to another shelf, rename a shelf, or delete one, and the books follow straight away. Nothing is
  copied into the books, so there is nothing to undo.
- A copy given its own shelf location (when it was added, or by editing the copy) keeps it. Leave that box blank to use
  the genre’s shelf.

## 0.18.0 — Flagged books
- **Collection → Flagged books** lists books whose details suggest they may not suit your students, with the reason:
  the word found and where (subject headings, description, title, tags or genre), or Google Books rating it “Mature”.
  The words are marked in the description so you can judge at a glance.
- Books are checked automatically when they are added, looked up or edited. Books already in the library are checked
  too: at once with what is stored, and their online details (subject headings, maturity rating) are fetched gently in
  the background.
- For each flagged book choose **Keep — it’s fine**, **Hide from students** (off the student catalog and student
  holds; staff still see it) or **Remove from library** (shelf copies are withdrawn; checked-out copies are listed to
  withdraw when they come back). An optional note is kept with the decision, and every decision is in the audit log.
  A kept book is not flagged again for the same words. **Review again** reopens a decision.
- **Nothing is hidden or removed automatically** — a person decides every time.
- Staff can flag any book by hand (**Flag for review** on the book’s page, with a reason).
- **What gets flagged** is a word list you can change (one category per line). Saving re-checks every book.
  Automatic flagging can be turned off.
- Flags come from catalog details, not from reading the book, so some fine books are flagged and some books are missed.
- New permission “Review flagged books” (Administrators by default; can be given to other roles in Staff & roles).

## 0.17.0 — Much better at reading covers and spines
- **A new, much stronger text reader for cover and spine photos** (PaddleOCR, made for real-world photos: shiny covers,
  fancy fonts, angled or upside-down spines). The app now tries several searches from what it reads — title + author,
  title alone, then everything — and merges the results, so a wrong word no longer spoils the search.
- Measured on 24 realistic phone-style photos of covers and spines (tilted, glare, upside-down, small text): the right
  book was among the top 3 results **24 out of 24** times, against 12 out of 24 with the old reader.
- The printed-ISBN reader (for older paperbacks) uses the new reader first too, with the old one as a backup.
- The new reader runs in its own helper process: if it ever fails or can't run on a computer, the library keeps
  running and quietly uses the older reader instead.
- Downloads are larger because of the reading models (about 110 MB each for Windows and Linux).

## 0.16.0 — Find a book from a photo of its cover or spine
- **Add a book → Photo of the cover or spine:** when a book has no barcode (or it won't scan), take a picture of the
  front cover or the spine. The app reads the title and author (the biggest words; spines are read turned both ways),
  shows matching books — already in your library, and found online by Open Library / Google Books, with covers — and
  the one you pick fills in all the details and the cover, like an ISBN scan. You can fix the words and search again.
- **Check out and Return → Find by cover or spine photo:** finds the book in your library from a picture, then carries
  on as if it had been scanned.
- On phones the camera app opens; on a computer with a webcam a live picture with **Take picture** appears.
- Online search needs internet; your own library is always searched. Details found online come from one edition of the
  book — the screen reminds you to check the publisher and year against the book in your hand.

## 0.15.0 — No typing: the app reads the ISBN printed on the back
- When an older paperback's barcode doesn't contain the ISBN, the app now **reads the printed "ISBN 0-425-06794-7" line
  from the camera picture** (text recognition on the library computer — no internet). It works in Add a book (the ISBN
  fills in and the details are looked up), Quick add (the book is added by itself) and Check out / Return (it shows
  “Is this the book?” with the title — one tap to link).
- If the picture isn't clear enough, **Take a photo of the ISBN** lets you photograph the printed line up close.
  Typing remains possible.
- Safety: an ISBN is only accepted when its check digit is right and it has exactly 10 or 13 digits; at the desk you
  see the book's title before anything is linked. A problem in the reader never affects the rest of the library.
- Downloads are larger (text recognition): about 65 MB for Windows and 77 MB for Linux.

## 0.14.4 — Older paperbacks: big barcode + small barcode
- Older mass-market paperbacks have a store barcode that only says *publisher and price* (e.g. `0 71831 00350 8` =
  Berkley, $3.50 — shared by many books) plus a small 5-digit barcode beside it that identifies the title. The camera
  now reads **both together**, and a book's store barcode is saved as the pair (e.g. `0071831003508+06974`), so two
  different paperbacks with the same price are never mixed up.
- If only the big barcode is read and the pair is needed, the app asks you to scan again (so the small barcode is read)
  or type the ISBN — it never guesses, and it won't link the big barcode on its own.
- ISBN barcodes with a small **price** barcode beside them (e.g. `51299`) are handled: the price part is ignored.
- The camera now uses the bundled scanner on every device (phones' built-in scanners ignore the small barcode).
- Note: the ISBN is not worked out from the small barcode — on some books it is misprinted (on the test book the bars say
  06974 while the ISBN is 0-425-06794-7). Each book's pair is linked to its ISBN once instead.

## 0.14.3 — Link store barcodes right at the desk
- Scanning a store barcode (UPC) that isn't linked yet at **Check out** or **Return** now opens a small box asking for
  the book's ISBN. Type it once (e.g. 0425067947) and the checkout or return carries on; from then on that store
  barcode just works. In the batch checkout list, such a line has a **Link** button.

## 0.14.2 — Paperbacks with store barcodes
- Fixed: books whose back cover has a **store barcode (UPC)** instead of an ISBN barcode — common on mass-market and
  kids' paperbacks — couldn't be scanned (the camera ignored them; a USB scanner gave "not a valid ISBN").
- The camera now reads store barcodes (UPC-A, UPC-E). The first time, the app explains it's a store barcode and asks for
  the ISBN (printed on the book, or the ISBN barcode inside the front cover); the store barcode is then remembered for
  that book. After that, scanning the store barcode works in Add a book, Quick add, Check out and Return.
- Books have a new **Store barcode (UPC)** field (Add a book / Edit), shown on the book's page.

## 0.14.1 — Updating on Windows: just click the icon
- Clicking the usual library icon now looks for a newer version you downloaded — an extracted folder or the zip itself
  in Downloads, Documents or Desktop (including OneDrive) — unpacks it if needed, and switches over (backup first). The
  desktop and Start menu icons then point to the new version. Before, the icon kept opening the old version until the
  new folder's Start Library was opened once.
- A damaged or incomplete download is detected and skipped with a message (the current version keeps running).

## 0.14.0 — Student or staff? and student sign-in on any device
- The Connect a phone QR code now opens a **“Who are you?”** page with **I’m a student** and **I’m staff** buttons.
  Students go straight to the catalog; staff go through the one-time phone setup to the staff sign-in.
  Typing the library’s address on another device shows the same page.
- **Student sign-in works on students’ own devices without a certificate warning:** the student catalog (and only that —
  never staff pages) also works over a plain connection on the school network. Devices that trust the library
  certificate use the secure address automatically. Turn this off with `LIBRARY_STUDENT_HTTP=no` in `.env`.
- **Printable QR poster** for students (Connect a phone → *Print a QR poster for students*).
- Library cards printed with sign-in codes now show where to sign in (e.g. `http://applesprings-library.local:3000/catalog`).
- Fixed: the **Print** buttons on the library-card and label pages did nothing (blocked by the page's security rules).

## 0.13.1 — Menu scrolls on its own
- On computers and tablets, the menu on the left stays in place and scrolls separately from the page on the right,
  and it keeps its position when you open another page. Phones keep the fold-away menu.

## 0.13.0 — Windows version
- New **Windows 10/11 package** (`AppleSpringsLibrary-<version>-windows-x64.zip`): **Start Library.exe** and **Stop Library.exe**
  with the library icon, bundled Node.js and Windows SQLite — no installation or admin rights needed to run it.
  Same features as Linux: phone question, automatic switch-over and backup when updating, app window (Edge), desktop and
  Start menu icons, friendly name. Saying Yes to phone access asks once for administrator permission to add a Windows
  Firewall rule (local network only).
- Data is kept in `C:\Users\<you>\AppleSpringsLibrary`; move files work between Linux and Windows.
- Stop Library now asks the library to shut down with a private one-time key (Windows has no polite stop signal).
- Fixed: program files in a folder whose name contains spaces (or on Windows) could not be found.

## 0.12.1 — Address shown in the app
- The library's address (for example **applesprings-library.local:3000**) is shown under the library name at the top of
  the menu, on the computer and on phones — visible even in the app window, which has no address bar.

## 0.12.0 — A real address: applesprings-library.local
- With phone access on, the library has a name: **https://applesprings-library.local:3000** for phones and laptops, and
  **http://applesprings-library.local:3000** on the library computer itself (instead of localhost or a number).
  The library computer answers for the name on the local Wi-Fi only (multicast DNS / Bonjour); its certificate now
  includes the name, and existing certificates are refreshed automatically at the next start (phones stay set up).
- The phone QR code still uses the number address (it works on every phone); the setup page then moves to the name when
  the phone supports it. Some Android phones can't look up .local names and keep using the number address.
- If the library computer can't look up its own name, or phone access is off, it keeps using http://localhost.
- Change the name with `LIBRARY_HOSTNAME=...` in `.env` (for example two libraries on one network).

## 0.11.5 — Phones: no certificate warning page
- **Connect a phone** now has one QR code. It opens a setup page that never shows a security warning. The page checks
  whether the phone already trusts the library: if yes, it goes straight to the library; if not, it shows the one-time
  steps (iPhone or Android first, depending on the phone) and continues by itself once they are done.
- iPhones using Chrome are told to open the page in Safari (only Safari can install the certificate), with a copy-link button.
- The iPhone steps now name the exact certificate to turn on in Certificate Trust Settings.

## 0.11.4 — No "Allow launching" prompt
- The desktop icon is marked as trusted for Ubuntu/GNOME, Xfce, KDE (Steam Deck), Cinnamon and MATE, so clicking it
  opens the library straight away instead of asking "Allow launching?" first.

## 0.11.3 — Stop button
- **Stop library** button at the top of every page, shown only on the library computer itself (not on phones or other
  computers, and not on the return station). It asks first, then turns the program off safely.

## 0.11.2 — App icon
- New app icon (an apple on an open book). **Start Library** now puts an **Apple Springs Library** icon on the desktop
  and in the applications menu (right-click it for *Stop the library*). The icon keeps working after updates.
- The library opens in its own app window (no tabs or address bar) when Chrome, Chromium, Edge or Brave is installed,
  including on Steam Deck. Otherwise it opens in the normal browser. Add `APP_WINDOW=no` to `.env` to always use the browser.
- The icon shows on browser tabs, and phones/tablets can use *Add to Home Screen* for the library or the student catalog.

## 0.11.1 — Student accounts on
- The school approved student accounts, so they are **on from the start** (also switched on when updating). Nothing to set.
- Printing library cards includes student sign-in codes automatically (untick the box to print cards without new codes).
- Reviews remain off until turned on in Settings.

## 0.11.0 — School features
- **Quick add (donations):** scan ISBN after ISBN; each scan adds a copy (or a new book with full details and cover).
  Books the services don't know go on a "needs details" list; **Undo** removes a mistaken scan; print the labels at the end.
- **Updates:** double-clicking a newer **Start Library** while an older version is running switches over by itself, saves
  an encrypted, verified backup first, and says so. An older copy opened by mistake just opens the running library.
- **Student catalog:** ★ Featured books (button on each book's page) and New arrivals, shown as cover tiles.
- **Self-service return station:** Return page → *Start self-service return station*. Students scan books back; the screen
  shows only the title and what to do (bin, or give it to the librarian). No names, holds or fines. Closing needs a staff password.
- **Library cards:** print 10 per page with a scannable barcode (whole class, grade or one student). Checkout accepts a
  scanned card or typed B-number. Optional printed sign-in codes for student accounts.
- **End of year** page: books still out by homeroom, archive a grade or homeroom (preview first, students with books out
  stay active unless chosen), move everyone up a grade in one step. New **Year-end summary** report.
- **Books nobody reads** report (not borrowed in 6/12/24/36 months, newly added books excluded).
- **Charts:** checkouts by month, busiest days and times, most borrowed books, collection by genre (hover for numbers, table view).
- **Move to another computer:** one passphrase-locked file with everything (books, students, history, covers, accounts,
  backup key, phone settings), brought in from the welcome page of a new copy.
- **Student accounts (off by default):** students sign in with their library card code or school Google account to see
  their books, due dates and holds, place holds (limit set in Settings), and rate/review books they have borrowed.
  Reviews appear only after staff approve them (new *Student reviews* page) and show the grade, never the name.
- Retention anonymisation now also clears phone, text consent, student email and sign-in code.

## 0.10.0 — Everything from the back cover; labels optional
- **Book details:** an ISBN scan now asks Open Library (Books API, edition and work records) and Google Books, and fills in
  title, subtitle, author, publisher, year, **pages** (new field), **description, language, edition, format, genre,
  series and number, and subject tags**. Each detail shows its source; unticking restores the previous value. Genre and
  format are matched from the sources' own words by weighing all subjects (one comic-adaptation subject no longer
  relabels a novel); series numbers come only from the source (including subtitles like "Wings of Fire #1").
- **Cover pictures:** saved automatically from Open Library; otherwise **Take a photo of the cover** (resized on the
  phone before upload). Covers are never taken from Google Books.
- Google Books: attribution shown, can be switched off, optional free `GOOGLE_BOOKS_API_KEY`; status shown on System status.
- **Circulation without labels:** check out and return by scanning the ISBN. Checkout picks an available copy (or the
  borrower's held copy); returns ask which student when several copies are out. Inventory explains ISBNs can't count copies.
- Fixed: lookup reported "not found" instead of "can't reach the service" when Google Books was off and Open Library was down.

## 0.9.0 — Add books by scanning the back cover with a phone
- **Add a book** has a **Scan ISBN with camera** button: it reads the ISBN (EAN-13) barcode on the back cover, closes the
  camera, fills in the ISBN and starts the lookup automatically. Library AS labels and other barcodes are ignored there
  with a helpful hint. Works on iPhone and Android (bundled decoder, no outside internet).
- The ISBN box is now the first field when adding or editing a book.
- Phones: the menu folds away behind a **Menu** button so pages start with their content; header controls are compact.

## 0.8.0 — Ask once about phone access at start
- The first double-click on **Start Library** asks (desktop dialog, before the library starts) whether phones and tablets
  on the same Wi-Fi may use it. **Allow** sets up network access and the HTTPS certificate and opens the Connect a phone
  page; **Only this computer** keeps it private. The answer is remembered (`PHONE_ACCESS` in `.env`) and can be changed on
  the Connect a phone page.
- When allowed, each start silently refreshes the certificate if the computer's Wi-Fi address changed or the certificate
  is within 30 days of expiring (same certificate authority, so phones stay set up).
- Works with GNOME (zenity) and KDE/Steam Deck (kdialog) dialogs; without either, it starts private and asks next time.

## 0.7.0 — Connect a phone (QR codes)
- New **Connect a phone** page (administrators): one click on the library computer allows devices on the same Wi-Fi,
  creates the HTTPS certificate for the computer's address(es) and restarts the library automatically. It then shows
  two QR codes: **Step 1** opens a phone-setup page that downloads the school library certificate with iPhone/Android
  instructions; **Step 2** opens the library. Detects when the computer's address changes and offers a one-click
  update (same certificate authority, so phones stay set up). Changing these settings works only at the library computer itself.
- One port now serves both HTTPS (other devices) and plain HTTP for the library computer itself, so the host's browser
  never shows a certificate warning and no extra firewall port is needed. Plain-HTTP visits from other devices only reach
  the phone-setup page; everything else redirects to https. Session cookies are marked Secure per HTTPS request.
- Fixed: certificate instructions recommended ports 443/80, which a normal Linux user cannot open (e.g. Steam Deck).
- Fixed: QR-code labels/images failed to render (bwip-js rejected an empty height option).
- Optional `LIBRARY_LAN_ADDRESSES` setting to choose the address on computers with several networks.

## 0.6.0 — Camera scanning on any phone
- The camera button now works on iPhone (Safari/Chrome), Firefox and Windows/Linux browsers via the bundled
  `barcode-detector` ponyfill (ZXing-C++ WebAssembly). It is served by the library host (no CDN, works without outside
  internet), its checksum is verified when vendored (`node scripts/vendor-scanner.mjs`), and it loads only when the
  browser lacks a built-in detector. CSP adds only `'wasm-unsafe-eval'`.
- The camera turns off when leaving the page; phones vibrate on a successful scan; a clear hint appears when a phone
  uses the non-secure http:// address.
- New end-to-end tests feed a real Code 128 label to the browser as a simulated webcam (scan → copy page; scan → checkout).

## 0.5.0 — Double-click Linux package
- `npm run package:linux` builds `AppleSpringsLibrary-<version>-linux-x64.zip` with a bundled Node.js runtime
  (checksum-verified download), compiled app and production libraries. No terminal, no install, works offline.
- Native **Start Library** / **Stop Library** launchers. Start opens the browser and reuses a running server instead of
  starting a second one. Problems are shown in a desktop dialog, or an HTML page if no dialog tool exists, never only in a
  terminal. An applications-menu entry is added on first start.
- **First-run setup page**: create the first administrator in the browser. It only works from the host itself and only
  while no accounts exist.
- Data is kept in `~/AppleSpringsLibrary`, separate from the program, so updates never overwrite it.

## 0.4.0 — HTTPS, Google sign-in, email & text reminders
- **HTTPS:** `npm run make-cert` creates a school-owned root CA and host certificate (@peculiar/x509, ECDSA P-256),
  with an HTTP→HTTPS redirect and expiry warnings on the dashboard and status page.
- **Google Workspace sign-in** (`openid-client`: PKCE, state, nonce): requires a verified school-domain email and an
  existing active staff account; supports Google-only accounts. Local password accounts remain as a fallback.
- **Email reminders and pickup notices** (nodemailer/SMTP, e.g. the free Google Workspace relay) and **text messages**
  (Twilio). Messages are staff-approved, rechecked before sending, sent once even on a double-click, and need recorded
  consent for texts. Delivery is reported honestly: email shows "accepted, not confirmed"; texts show "delivered" only
  when the carrier confirms. Failures go to the dashboard.
- Borrower contact phone and text-consent fields, also importable from rosters.
- Retention period now set with a simple form (Settings → Retention). Messaging settings tab with a test-send button.
- New documents: `IT_NETWORK_REQUEST.md` and `MESSAGING_AND_SIGN_IN.md`.
- Tests: 68 unit/integration (including a real TLS handshake and Google sign-in against a local mock provider)
  and 18 browser end-to-end tests.

## 0.3.0 — Completing the brief
- **Catalog import** from CSV or Excel (.xlsx) with preview, likely-duplicate flags, add-copies-by-ISBN, protection against
  importing the same file twice, single-transaction commit, and label printing for the new copies.
- **Excel (.xlsx)** support for roster import, read with `read-excel-file`.
- **Edition merge**: shows the impact first (copies, loans, holds, conflicting holds), then runs in one atomic
  transaction. FIFO hold order is kept and the merged record is archived, not deleted.
- **Retention**: a validated policy for anonymizing archived borrowers. It is previewed first and applied only by an
  authorized person with a reason. The default keeps everything.
- **Offline**: checkouts, renewals and holds can now be queued (pending until the host re-validates them). Each computer
  remembers its own checkout mode.
- **ISBN lookup** retries automatically in the background and stores suggestions for review; it never edits the record.
- **Inventory**: manual checklist mode.
- **Reports**: server-generated PDF export.
- **Reminders**: messages can be edited.
- **Backups**: optional second destination (e.g. a USB drive), auditing when the backup key is created, and a restore
  routine shared by the CLI and automated tests.
- **Code quality**: ESLint (`npm run lint`). Removed the unused `uuid`/`zod` dependencies; `npm audit` reports 0
  vulnerabilities.
- **Tests**: 58 unit and integration tests, 17 browser end-to-end tests.

## 0.2.0 — Phases 1–6 core build
- Foundation: versioned migrations, individual staff accounts (bcrypt), database-backed sessions, lockout + rate limiting,
  roles with 35 granular permissions enforced on every API route, append-only audit log, CSRF and network guards, health endpoint.
- Catalog: editions vs. physical copies, sequential never-reused copy IDs (AS0001…AS10000+), genres/formats/tags/series,
  duplicate-edition review, Open Library ISBN lookup with per-field accept/reject, cover upload/download, search with typo
  tolerance, saved searches, comics view, series pages, Code 128 / QR / ISBN label sheets (letter sheets and thermal).
- Borrowers & circulation: categories/policies, name search, CSV roster import with preview/commit, immediate and batch
  checkout (atomic, limit-safe under concurrency), returns with exception review, renewals, school calendar + school-day due dates.
- Holds & finance: FIFO hold queue per edition, holds shelf, 5-school-day pickup window, idempotent expiry, queue corrections;
  append-only ledger with overdue/replacement charges, payments, waivers, corrections, refunds, optional two-person approval;
  damage/repair/clear, missing, lost (fees stop at lost date) and recovery workflows.
- Inventory & reports: scan/manual inventory with resumable sessions and explicit reconciliation; all seven reports with
  print view and CSV export; public catalog page and searchable PDF book directory (allow-listed fields only).
- Reliability: encrypted (AES-256-GCM) verified backups, restore tests, guided restore command, daily automatic backups,
  overdue-reminder review queue (manual workflow), offline queue for returns/inventory scans with idempotent sync and
  conflict review, system status page, synthetic demo dataset in a separate database.
- Tests: 45 unit and integration tests (18 of them over HTTP) + 13 browser end-to-end tests.

## 0.1.0 — Initial skeleton (provided)
