S=/private/tmp/claude-501/-Users-seanodell-Development-worktrees-maint-bus-repair-follow-quiet-seanodell-coordinator/bb9be75d-c1f7-4189-91bf-43397c2ae329/scratchpad/exp
B=/tmp/fqsb
lsof -nP -t -iTCP:18787 -iTCP:18788 -sTCP:LISTEN | xargs kill 2>/dev/null; sleep 1
rm -rf $B && mkdir -p $B/bus $B/web && echo '{"version":1}' > $B/bus/state.json
unset COORD_AGENT_TOKEN COORD_AGENT_ID
export COORD_BUS_DIR=$B/bus EXP_PAGE=18787 EXP_BUS=18788 PYTHONPATH=/Users/seanodell/Development/worktrees/maint/bus-repair-follow-quiet/seanodell/coordinator/src
cd $S
(python3 driver.py serve >> $B/web/events.log 2>&1 &)
for i in $(seq 40); do nc -z 127.0.0.1 18787 2>/dev/null && break; sleep 0.25; done
python3 driver.py probe ${1:-25} > probe.log 2>&1 &
sleep 1
EXP_DELAY=3 python3 driver.py restart > restart.log 2>&1
sleep 3
cat restart.log; echo ---; cat probe.log; echo ---; cat $B/web/events.log
pkill -f "driver.py (serve|probe)"; true
