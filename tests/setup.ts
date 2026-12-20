/**
 * Removal tests must never talk to the production bucket. These values are
 * fake. The route tests also mock S3Client.send and refuse any other bucket.
 */
process.env.R2_ACCOUNT_ID = "test-account";
process.env.R2_ACCESS_KEY_ID = "test-key";
process.env.R2_SECRET_ACCESS_KEY = "test-secret";
process.env.R2_BUCKET = "test-bucket";
delete process.env.VIEWER_PASSWORD;
