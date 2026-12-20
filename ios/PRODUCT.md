# Prescription Tracker

<!-- impeccable:product-schema 1 -->

## Platform

ios

## Users

People who track the tablets they have left and plan when to reorder. The web app already holds their prescriptions, deliveries, categories, notes, pack photos and reminder preferences.

## Product purpose

Answer “What do I need to order next?” and let someone record a delivery while holding the pack. Estimates assume the entered daily use. This is a stock tracker, not a dosing adviser.

## Capabilities and constraints

Keep existing Firebase accounts working, including Google, email, two-factor authentication and email preferences. Keep stock and reordering separate from email reminders. A person should be able to tell when a change is still on this phone and when it has reached their account.

## Implementation choices

The request leaves the implementation and new features open. Use SwiftUI, iOS 18 or later, a private on-device library independent of account data, opt-in reminders and the existing blue heart mark. Use fictional records for tests. Keep the web client and email service running independently.
