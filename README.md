# Group Order

A shared takeout menu for group orders. The organizer imports a menu and sends a link. Everyone can add their own items and notes from their phone, and the organizer gets a live tally by dish and by person.

- Organizers sign in with Google to import menus, start orders, and close ordering.
- Guests follow an order link, enter a display name, and add their own items and notes.
- While ordering is open, anyone who has joined can change quantities or remove items for anyone, right from the whole-order view. Notes stay with whoever wrote them.
- Changes appear live, and the page reconnects by itself after a phone sleeps or switches networks.
- The organizer can copy the tally as text for placing the order. Each order keeps a snapshot of its menu.
- The app uses plain HTML, CSS, and JavaScript with Firebase Hosting, Authentication, and Firestore. There is no build step.

## Run your own copy

1. Create a Firebase project, register a web app, and create its default Cloud Firestore database. Enable **Google** and **Anonymous** sign-in under Authentication, and complete the Google provider setup with your own support email.
2. Install the [Firebase CLI](https://firebase.google.com/docs/cli), sign in, then deploy the included Firestore rules and Hosting configuration to your project.

   ```sh
   firebase login
   firebase deploy --only firestore:rules,hosting --project YOUR_PROJECT_ID
   ```

3. Open the Hosting URL and sign in with Google immediately. The first Google account to sign in becomes the organizer for that installation, so claim ownership before sharing the site. Paste the contents of [sample-menu.json](sample-menu.json) to import a fictional menu. Start an order and try its link in a private browser window to see the guest flow.

Hosting serves the app's Firebase configuration at `/__/firebase/init.json`. For your own menus, use [the menu JSON schema](public/menu.schema.json). Items with multiple sizes or market prices can use `priceText`. A `null` numeric price leaves the item out of the calculated total.

Treat an order link as an invitation. Anyone who has it can open the order, see participant names and selections, and, after entering a name, change quantities or remove items while ordering is open. Firestore rules enforce which documents guests and the organizer can change.
