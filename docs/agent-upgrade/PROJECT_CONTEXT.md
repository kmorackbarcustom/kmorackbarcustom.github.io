# Project Context: Booking and Staff Administration

This document gives a system overview without customer names, contact details, order identifiers, or repair histories.

Staff-facing pages use a shared browser authentication helper.
The helper exchanges a passcode for an issued session and removes legacy passcode storage.

## Staff session overview

Protected requests send the issued session through the internal proxy.
A rejected session triggers one renewal attempt; another rejection ends the request.
The interface distinguishes wrong passcodes, outdated sessions, and temporary service failures.
If a browser cannot show a passcode dialog, the page displays a recovery message.

Passcodes are not saved in browser storage.

Application pages cover booking, orders, inventory, settings, audit history, and staff replies.




## System overview

### Booking and scheduling

Booking requests are validated and recorded through database functions.
Scheduling assigns dates using configured capacity and calendar rules.
Customer pages and staff tools use the shared API layer.
Server functions send staff notifications for configured events.
Tests use synthetic records and temporary local services.




### Data and verification

Database changes are represented by versioned migration files.
Local tests exercise database behavior against a temporary PostgreSQL instance.
A local test result does not establish deployed or customer-facing behavior.
Verify hosted behavior separately before relying on it.
Keep customer records out of project documentation.



| รวมรหัสร้าน KMO เหลือ (ไม่เก็บค่าในรีโป) ตัวเดียว | unify internal-proxy verifier + staff-reply `STAFF_PASSCODE` secret |


## Implementation summary

The shared authentication helper stores an issued session and supports one retry after a rejected session.

The browser clears legacy passcode entries when authentication is configured.

Booking and vehicle intake checks run against temporary local database instances.
Test infrastructure can locate PostgreSQL tools from PATH or a configured directory.
Temporary test data is stored under the operating system temporary directory by default.




## Maintenance notes

Keep user-facing behavior, database changes, and test evidence documented separately.
Review current source and deployed behavior before making operational assumptions.
Do not copy customer identifiers or contact data into this overview.



| Brief | Approved in `adb48ed` |

This overview is intentionally limited to anonymized application behavior.



























- ⛔ No Phase 5 code started. Next action after clean docs commit is a separate Phase 5 brief.












































































This summary excludes customer-specific records.
