-- CreateIndex
CREATE INDEX "Customer_token_idx" ON "Customer"("token");

-- CreateIndex
CREATE INDEX "Driver_minKm_idx" ON "Driver"("minKm");

-- CreateIndex
CREATE INDEX "Review_rideId_idx" ON "Review"("rideId");

-- CreateIndex
CREATE INDEX "Ride_customerId_createdAt_idx" ON "Ride"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "Ride_customerId_driverId_createdAt_idx" ON "Ride"("customerId", "driverId", "createdAt");

-- CreateIndex
CREATE INDEX "Ride_driverId_idx" ON "Ride"("driverId");

-- CreateIndex
CREATE INDEX "Session_token_idx" ON "Session"("token");

-- CreateIndex
CREATE INDEX "Session_customerId_idx" ON "Session"("customerId");
