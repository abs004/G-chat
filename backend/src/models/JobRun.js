import mongoose from "mongoose";

/**
 * Records the last successful run of a named scheduled job.
 *
 * The unique `name` index plus the atomic "claim the day" update is what makes
 * jobs exactly-once per IST day across restarts and overlapping deployments.
 */
const jobRunSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    unique: true,
  },
  // YYYY-MM-DD in IST (Asia/Kolkata), not the server's local timezone.
  lastRunDate: {
    type: String,
    required: true,
  },
  lastRunAt: {
    type: Date,
    default: null,
  },
});

const JobRun = mongoose.model("JobRun", jobRunSchema);

export default JobRun;
