# Deploy

One Render web service runs the API, worker and outbox publisher as three processes
(`dist/all.js`). Render Key Value holds the queue. MongoDB Atlas holds the data, because
transactions need a replica set.

## 1. MongoDB Atlas

1. Create a free M0 cluster at https://cloud.mongodb.com, in Mumbai or Singapore.
2. **Database Access**: add a user with "Read and write to any database".
3. Leave **Network Access** empty until the Render service exists (step 2.4).
4. Copy the connection string and add the database name before the `?`:
   `mongodb+srv://USER:PASSWORD@CLUSTER.mongodb.net/tomato_live?retryWrites=true&w=majority`

## 2. Render

1. At https://dashboard.render.com choose **New > Blueprint** and connect this repository.
   Render reads `render.yaml`.
2. Enter `MONGODB_URI` (the Atlas connection string), `PAYMENT_WEBHOOK_SECRET` (from the brief)
   and, if you have one, a Gemini key as `SUPPORT_AI_API_KEY`. The rest is filled in for you.
3. Apply. The first deploy fails because Atlas does not accept Render's addresses yet.
4. On the web service, open **Connect > Outbound** and copy the address ranges. Add each one in
   Atlas under **Network Access**, then choose **Manual Deploy** on Render.

## 3. Check it

1. `https://YOUR-APP.onrender.com/health/ready` returns `"status":"ready"`.
2. Open the site, place an order, mark it ready and watch it reach "Delivered".
3. Run the race test on the page.
4. Repeat from a phone on mobile data.

## Staying online until 31 January 2027

The free web service has 0.1 CPU, sleeps after 15 idle minutes and takes about 30 seconds to wake.
It delivered only 146 of 300 orders in the brief's load scenario. `0.5c-512mb` (0.5 CPU, $7 a month
in December 2026, billed by the second) stays awake and handled all 300 in a local test with the same
CPU limit. To switch, change `plan: free` to `plan: 0.5c-512mb` on the web service in `render.yaml`.
A change made only in the dashboard is undone by the next Blueprint sync.

Free Key Value loses its data when it restarts. The publisher queues waiting orders again
within about two minutes, so no order is lost.
