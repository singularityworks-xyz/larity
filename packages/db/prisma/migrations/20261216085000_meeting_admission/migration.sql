CREATE TABLE meeting_admission (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  release TEXT NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity IN (0,5,10,25,50,100)),
  evidence TEXT NOT NULL
);
INSERT INTO meeting_admission VALUES (1, '', 0, '');
