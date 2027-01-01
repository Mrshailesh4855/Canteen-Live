# Project Notes — Real-Time Canteen Order System (CanteenLive)

## Is this topic new?
Online food ordering itself is not new (Zomato/Swiggy exist). What makes this a good mini-project:
those apps don't solve the **campus canteen** problem — one counter, 200 students, 20-minute break,
everyone crowding and shouting at once. This system is built for that exact problem, with features
general apps don't focus on: **live queue position/ETA, token + pickup code, rush level, real stock
control, and a staff Kanban queue**. For a college mini-project this is a fresh, practical, demonstrable topic.

## Problem statement
During breaks, students crowd the canteen counter, wait in long queues, and don't know when their
food will be ready. Staff take orders verbally, which causes confusion, wrong orders and delays.

## Proposed solution
A web app where students order from their mobile and track the order live
(Placed → Accepted → Preparing → Ready). Staff get a real-time order queue and update the status
with one click. Students come to the counter only when their token is Ready.

## Objectives
1. Reduce crowd and waiting time at the canteen counter.
2. Give students live order status and an estimated waiting time.
3. Give staff an organised, real-time order queue.
4. Prevent over-ordering with live stock control.
5. Generate daily insights (revenue, popular items, rush hours).

## System architecture
```
Student phone ──┐                        ┌── Staff dashboard
                │  REST API (orders,     │
                ├── menu, status) ───────┤
                │                        │
                └── SSE live stream ◄────┘
                    (server pushes every
                     change instantly)
                         │
                  Node.js server
                  (zero dependencies)
                         │
                  data/db.json
               (menu, orders, stock)
```

- **Frontend:** HTML, CSS, JavaScript (responsive, mobile-first)
- **Backend:** Node.js (built-in `http` module — no external packages)
- **Real-time:** Server-Sent Events (SSE) — server pushes updates; no polling/refresh
- **Database:** JSON file with atomic writes (easy to migrate to MySQL/MongoDB later)

## Why SSE and not polling/WebSockets?
- Polling wastes requests and still feels delayed.
- WebSockets are two-way; here updates mainly flow server → client, so SSE is simpler,
  auto-reconnects, and works over normal HTTP. Perfect fit for live status/queue.

## Modules
1. **Student module** — menu, search/filter, cart, checkout, token, live tracking, cancel, reorder.
2. **Staff module** — PIN login, live Kanban queue, status control, menu/stock control, stats.
3. **Real-time module** — SSE broadcast of order/menu/stats changes to all clients.
4. **Admin/insights** — revenue today, top items, average prep time, rush level.

## Future scope
- Real UPI payment gateway (Razorpay), OTP login
- MySQL/MongoDB database, multiple canteen counters
- Push notifications (Firebase), QR-code pickup scanning
- Pre-order for a fixed break time, wallet/loyalty points
- Deploy online (Render/Railway) so it works beyond campus Wi-Fi

## Viva Q&A (likely questions)
1. **What is real-time in your project?** Order status, staff queue, stock and stats update on all
   screens instantly using Server-Sent Events — no page refresh.
2. **Why SSE over WebSocket?** Updates are one-way (server → client); SSE is simpler, auto-reconnects,
   and runs on plain HTTP.
3. **How is the ETA calculated?** Item preparation time + 3 minutes per order ahead in the live queue.
4. **How do you prevent ordering sold-out items?** Stock is checked and decremented on the server at
   order time; cancelling releases stock back.
5. **How is staff access protected?** Staff APIs require a PIN header; students can only see/cancel
   their own orders (matched by mobile number).
6. **Where is data stored?** A JSON file database with atomic writes; structure mirrors tables
   (menu, orders) so it can move to SQL easily.
7. **How would you scale it?** Move to a real DB, add payment gateway + OTP login, deploy on cloud,
   use WebSockets/Redis pub-sub for many counters.
8. **What problem does it solve?** Crowding, long queues, verbal-order confusion and unknown waiting
   time during short college breaks.
