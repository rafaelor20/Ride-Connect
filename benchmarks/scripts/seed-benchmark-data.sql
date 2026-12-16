-- Deterministic benchmark dataset expansion for realistic performance testing
-- Ensures Ride-Connect has realistic row counts so missing indexes, N+1, and over-fetching surface clearly.
-- Idempotent: only inserts if fewer than 4000 rides exist.

DO $$
DECLARE
  v_ride_count INT;
  v_main_customer_id INT;
  v_driver_ids INT[];
  v_origin_ids INT[];
  v_dest_ids INT[];
  v_cust_ids INT[];
  i INT;
  v_cust_id INT;
  v_drv_id INT;
  v_ori_id INT;
  v_dst_id INT;
  v_ride_id INT;
BEGIN
  SELECT count(*) INTO v_ride_count FROM "Ride";
  IF v_ride_count >= 4000 THEN
    RAISE NOTICE 'Benchmark dataset already present (% rides). Skipping.', v_ride_count;
    RETURN;
  END IF;

  SELECT id INTO v_main_customer_id FROM "Customer" WHERE email = 'user@test.com' LIMIT 1;

  -- Add 100 synthetic customers
  FOR i IN 1..100 LOOP
    INSERT INTO "Customer" (name, email, password, "createdAt", "updatedAt")
    VALUES (
      'Bench User ' || i,
      'bench.user.' || i || '@example.com',
      '$2b$12$dummyhashplaceholderforbenchmarkonly00000000000000000000',
      NOW() - ((i % 90) || ' days')::INTERVAL,
      NOW()
    )
    ON CONFLICT (email) DO NOTHING;
  END LOOP;

  SELECT array_agg(id ORDER BY id) INTO v_cust_ids FROM "Customer";
  SELECT array_agg(id ORDER BY id) INTO v_driver_ids FROM "Driver";
  SELECT array_agg(id ORDER BY id) INTO v_origin_ids FROM "Origin";
  SELECT array_agg(id ORDER BY id) INTO v_dest_ids FROM "Destination";

  -- Add 600 historical sessions (makes unindexed Session.token sequential scans visible)
  FOR i IN 1..600 LOOP
    v_cust_id := v_cust_ids[1 + (i % array_length(v_cust_ids, 1))];
    INSERT INTO "Session" ("customerId", token, "createdAt")
    VALUES (
      v_cust_id,
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.bench_session_token_' || i || '_' || md5(i::text),
      NOW() - ((i % 60) || ' days')::INTERVAL
    );
  END LOOP;

  -- Add 5,000 rides (including 400 for user@test.com and 4,600 across other customers)
  FOR i IN 1..5000 LOOP
    IF i <= 400 THEN
      v_cust_id := v_main_customer_id;
    ELSE
      v_cust_id := v_cust_ids[1 + (i % array_length(v_cust_ids, 1))];
    END IF;
    v_drv_id := v_driver_ids[1 + (i % array_length(v_driver_ids, 1))];
    v_ori_id := v_origin_ids[1 + (i % array_length(v_origin_ids, 1))];
    v_dst_id := v_dest_ids[1 + (i % array_length(v_dest_ids, 1))];

    INSERT INTO "Ride" (
      "customerId", "driverId", "originId", "destinationId",
      "distanceInKm", "durationInSec", "valueInCents", "createdAt", "updatedAt"
    )
    VALUES (
      v_cust_id, v_drv_id, v_ori_id, v_dst_id,
      5 + (i % 35),
      300 + ((i % 40) * 60),
      1000 + ((i % 50) * 150),
      NOW() - ((i % 120) || ' days')::INTERVAL - ((i % 1440) || ' minutes')::INTERVAL,
      NOW()
    )
    RETURNING id INTO v_ride_id;

    -- Add reviews for 30% of rides (~1,500 reviews)
    IF (i % 10) < 3 THEN
      INSERT INTO "Review" ("rideId", rating, comment, "createdAt", "updatedAt")
      VALUES (
        v_ride_id,
        3 + (i % 3),
        'Benchmark review comment #' || i || ' - smooth and reliable trip.',
        NOW() - ((i % 120) || ' days')::INTERVAL,
        NOW()
      );
    END IF;
  END LOOP;

  ANALYZE;
  RAISE NOTICE 'Benchmark dataset seeded successfully.';
END $$;
