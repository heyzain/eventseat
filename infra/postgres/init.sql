\set ON_ERROR_STOP on
\getenv migrator_pwd DB_MIGRATOR_PASSWORD
\getenv api_pwd DB_API_PASSWORD
\getenv worker_pwd DB_WORKER_PASSWORD

CREATE ROLE eventseat_migrator LOGIN PASSWORD :'migrator_pwd';
CREATE ROLE eventseat_api LOGIN PASSWORD :'api_pwd';
CREATE ROLE eventseat_worker LOGIN PASSWORD :'worker_pwd';

CREATE DATABASE eventseat_dev OWNER eventseat_migrator;
CREATE DATABASE eventseat_test OWNER eventseat_migrator;
REVOKE ALL ON DATABASE eventseat_dev, eventseat_test FROM PUBLIC;
GRANT CONNECT ON DATABASE eventseat_dev, eventseat_test TO eventseat_api, eventseat_worker;

\connect eventseat_dev
REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA eventseat AUTHORIZATION eventseat_migrator;
GRANT USAGE ON SCHEMA eventseat TO eventseat_api, eventseat_worker;
ALTER ROLE eventseat_api IN DATABASE eventseat_dev SET search_path = eventseat;
ALTER ROLE eventseat_worker IN DATABASE eventseat_dev SET search_path = eventseat;

\connect eventseat_test
REVOKE ALL ON SCHEMA public FROM PUBLIC;
