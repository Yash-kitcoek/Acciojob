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
   and, if you have one, `ANTHROPIC_API_KEY`. The rest is filled in for you.
3. Apply. The first deploy fails because Atlas does not accept Render's addresses yet.
4. On the web service, open **Connect > Outbound** and copy the address ranges. Add each one in
   Atlas under **Network Access**, then choose **Manual Deploy** on Render.

## 3. Check it

1. `https://YOUR-APP.onrender.com/health/ready` returns `"status":"ready"`.
2. Open the site, place an order, mark it ready and watch it reach "Delivered".
3. Run the race test on the page.
4. Repeat from a phone on mobile data.

## Staying online until 31 January 2027

The free web service sleeps after 15 idle minutes and takes about a minute to wake. Change
`plan: free` to `plan: starter` on the web service to avoid that for evaluators.

Free Key Value loses its data when it restarts. The publisher queues waiting orders again
within about two minutes, so no order is lost.
