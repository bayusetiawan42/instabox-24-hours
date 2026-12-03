import { createCloudflareWorker } from "instabox-24-hours/cloudflare";

export default createCloudflareWorker({
  workerName: "instabox-24-hours-example",
  cron: "*/5 * * * *",
});
