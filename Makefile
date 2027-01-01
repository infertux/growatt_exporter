CC?=clang
#CC?=gcc
RM=rm -fv
CFLAGS=$(shell pkg-config --cflags libbsd libconfig libmodbus libmosquitto)
LIBS=$(shell pkg-config --libs libbsd libconfig libmodbus libmosquitto) -pthread
SRCS=src/*
TESTS=tests/*.c

all: growatt_exporter

doc: $(SRCS)
	doxygen .doxygen

growatt_exporter: $(SRCS)
	$(CC) -v $(CFLAGS) -Wall -Werror -O3 -o growatt_exporter src/*.c $(LIBS)

lint:
	clang-format --Werror --dry-run --style=file $(SRCS) $(TESTS)
	clang-tidy --checks='*,-altera-id-dependent-backward-branch,-altera-unroll-loops,-bugprone-assignment-in-if-condition,-cert-err33-c,-clang-analyzer-security.insecureAPI.DeprecatedOrUnsafeBufferHandling,-cppcoreguidelines-avoid-magic-numbers,-llvm-header-guard,-llvmlibc-restrict-system-libc-headers,-readability-function-cognitive-complexity' --format-style=llvm $(SRCS) $(TESTS) -- $(CFLAGS)
.PHONY: lint

test-metrics: growatt_exporter $(TESTS)
	$(CC) $(shell pkg-config --cflags libbsd libmodbus) -Wall -Werror -o tests/mock-server $(TESTS) $(shell pkg-config --libs libbsd libmodbus)
	bash tests/metrics.sh read-only
	bash tests/metrics.sh sync-clock
.PHONY: test-metrics

test: growatt_exporter $(TESTS)
	$(CC) -v $(shell pkg-config --cflags libbsd libmodbus) -Wall -Werror -o tests/mock-server $(TESTS) $(shell pkg-config --libs libbsd libmodbus)
	./growatt_exporter tests/config-mqtt-missing-username.conf >/tmp/growatt-mqtt-config-error.log 2>&1; test $$? -eq 1
	grep -q "Missing required 'mqtt.username' setting in configuration file" /tmp/growatt-mqtt-config-error.log
	bash tests/mqtt.sh
.PHONY: test

clean:
	$(RM) growatt_exporter tests/mock-server
