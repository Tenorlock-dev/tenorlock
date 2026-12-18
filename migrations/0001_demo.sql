-- Disposable demo only. Each amount is a canonical decimal string of micros.
CREATE TABLE demo_obligations (
  id TEXT PRIMARY KEY NOT NULL,
  label TEXT NOT NULL,
  amount TEXT NOT NULL CHECK(length(amount) BETWEEN 1 AND 36
    AND amount NOT GLOB '*[^0-9]*' AND substr(amount,1,1) <> '0'),
  status TEXT NOT NULL CHECK(status IN ('open','settled','cancelled'))
);
INSERT INTO demo_obligations VALUES
 ('01','Compute reservation','250000000','open'),
 ('02','Inference credits','150000000','open'),
 ('03','Research agreement','100000000','open'),
 ('04','API renewals','80000000','open'),
 ('05','Milestone payable','120000000','open'),
 ('06','Previous purchase','55000000','settled'),
 ('07','Cancelled order','5000000','cancelled');
