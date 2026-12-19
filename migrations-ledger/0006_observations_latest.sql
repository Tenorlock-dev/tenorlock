-- Latest-observation lookups order by (observed_at DESC, id DESC) within one wallet and asset. With id in the
-- index, that order is the index order, so "the newest observation for this wallet and asset" is one index entry
-- instead of a scan and sort of the retained history. It replaces observations_latest (0004), which it covers,
-- so an inserted observation still updates the same number of indexes. Build N-1 never names either index.
CREATE INDEX observations_latest_by_id ON observations(workspace_id, wallet_id, asset_id, observed_at, id);
DROP INDEX observations_latest;
