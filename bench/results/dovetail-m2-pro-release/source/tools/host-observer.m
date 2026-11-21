// Sample the benchmark host without adding work to Chrome's measured intervals.
// Build on macOS with -fobjc-arc -framework Foundation -framework IOKit.
#import <Foundation/Foundation.h>
#import <IOKit/ps/IOPowerSources.h>
#include <errno.h>
#include <signal.h>
#include <stdlib.h>
#include <sys/sysctl.h>
#include <unistd.h>

int main(int argc,char **argv) {
    if (argc != 2) return 2;
    const pid_t owner = (pid_t)strtol(argv[1],NULL,10);
    if (owner < 2) return 2;
    while (kill(owner,0) == 0 || errno == EPERM) {
        @autoreleasepool {
            NSProcessInfo *host = NSProcessInfo.processInfo;
            NSArray *thermal = @[@"nominal",@"fair",@"serious",@"critical"];
            const NSInteger state = host.thermalState;
            CFTypeRef sources = IOPSCopyPowerSourcesInfo();
            NSString *power = sources ? (__bridge NSString *)IOPSGetProvidingPowerSourceType(sources) : nil;
            double load[3] = {0};
            getloadavg(load,3);
            int pressure = 0;
            size_t size = sizeof(pressure);
            const BOOL hasPressure = sysctlbyname("kern.memorystatus_vm_pressure_level",&pressure,&size,NULL,0)==0;
            NSDictionary *sample = @{
                @"utc":[[NSISO8601DateFormatter new] stringFromDate:NSDate.date],
                @"thermal":state >= 0 && state < (NSInteger)thermal.count ? thermal[state] : @"unknown",
                @"lowPowerMode":@(host.lowPowerModeEnabled),
                @"power":power ?: @"unknown",
                @"vmPressureLevel":hasPressure ? @(pressure) : [NSNull null],
                @"loadAverage":@[@(load[0]),@(load[1]),@(load[2])]
            };
            NSData *data = [NSJSONSerialization dataWithJSONObject:sample options:0 error:nil];
            fwrite(data.bytes,1,data.length,stdout);
            putchar('\n'); fflush(stdout);
            if (sources) CFRelease(sources);
        }
        sleep(30);
    }
    return 0;
}
