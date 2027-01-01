# The inverter container

`deploy.sh` runs the [readers](../reader) and an MQTT broker in a small Proxmox container, from another computer. Against the steps in [the install guide](../install/README.md#proxmox-container) it adds:

- any number of inverters and battery cables, listed in one file
- cables that come back by themselves when they are plugged in again
- a container that also starts when a cable is missing

It does not install the page or a history: VictoriaMetrics and the page run elsewhere, and collect the readings from the container.

## Set it up

1. Write the MQTT password, and nothing else, to a file on Proxmox that only root can read.
2. Copy `solar.example.toml` to `solar.toml` and change what differs in your house.
3. See which cables there are, and put them in `solar.toml`:

   ```bash
   export PVE=root@192.168.1.2
   proxmox/deploy.sh --list solar.toml
   ```

4. `proxmox/deploy.sh solar.toml`. It needs a `debian-12-standard` template in the storage `local`, and Python 3.11 on your computer.

Run it again after any change, here or in `solar.toml`. That restarts the broker and the readers.

The first inverter's readings are then on port 9105, the batteries' on 9106, each on the `metrics_port` in `solar.toml`. Home Assistant finds the inverters on the broker by itself. It can also change their everyday settings: the readers run with `--control`. **Changing the output priority can cut the power for a moment.**

## Moving a cable to Proxmox

1. A VM that claims a USB device by its ID can take the cable first. Home Assistant's Zigbee stick often has the same ID as an inverter's cable, so pin it to its port. Zigbee drops for a moment.

   ```bash
   lsusb -t                        # on Proxmox: here the stick is Bus 001, Port 003
   qm set 102 --usb0 host=1-3      # keep the stick in that port from now on
   ```

2. Run `deploy.sh`. The container waits for the cable.
3. Check the inverter's modes: whatever it is set to stays set.
4. Stop what reads the inverter now, and move the cable. The container has it within seconds.
5. `curl -s http://<the container>:9105/metrics | grep inverter_up` says 1.

Proxmox refuses to start a container with a missing device. So at boot `inverter-detach.service` takes absent cables out of its config, and `inverter-attach` puts them back when they are plugged in.

## More inverters and batteries

1. **Before plugging in** another cable with the same chip as one that is found by `chip:`, such as a second battery's CH340: run `deploy.sh --list solar.toml`, change the first one to the `port:` it shows, and deploy. From then on that cable stays in that port.
2. Plug the new cable in and run `--list` again. It shows each cable, what it is used as now, and the `usb` line for it.
3. Add it to `solar.toml`, at the end: batteries are numbered in this order, and their history goes by that number. An `[[inverter]]` gets the next `number` and a free `metrics_port`.
4. Collect the new port, and add the inverter to the page's [config.json](../web/README.md#several-inverters).
5. Run `deploy.sh`.

Only join the outputs of two inverters when the maker says both can run in parallel. Otherwise give each its own circuits.

## Tests

```bash
python3 -m unittest discover -s proxmox/tests
```

The tests of `inverter-attach.sh` need Linux.
