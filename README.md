# Prescription Tracker

Track deliveries and estimate when to reorder your prescriptions on the web or on an iPhone.

The [native iPhone app](ios/README.md) runs on iOS 18 and later. It can use an existing Firebase account or keep a separate library on one phone. The web app uses React, TypeScript and Firebase.

## About the estimates

This project is in active development. **Do not rely on it for medical needs.** Counts and dates depend on the quantities and daily use you enter. Check the actual pack before you order. Data accuracy and permanence cannot be guaranteed.

The web app, the reminder emails and the iPhone app work out stock the same way:

- Start dates and delivery dates are calendar dates, so daylight saving changes and time zones do not shift them.
- A delivery counts from its date, before that day's dose. A delivery dated after today does not count yet.
- Nothing is used before the start date. Days with no stock left do not use up a later delivery.
- Counts are after today's dose. The reorder date is the last covered day minus the prescription's delivery time (10 days unless set).

"Today" is your device's date in the web app. Reminder emails are sent at 09:00 UTC and use that day's UTC date. That is the same as your local date anywhere from UTC−9 to UTC+14. The web app and the reminder job share the same code for this arithmetic (`src/utils/supplyMath.ts` and `src/utils/civilDay.ts`, copied into `functions/src/utils/`).

## Naming

Suggestions for a better name are welcome in GitHub Issues.
