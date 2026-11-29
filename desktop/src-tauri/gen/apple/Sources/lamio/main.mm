#include "bindings/bindings.h"

#import <UIKit/UIKit.h>
#import <UserNotifications/UserNotifications.h>
#import <objc/runtime.h>

// iPhone push notifications (mails, messages, calls, events), sent by the Lamio server through Apple (APNs).
// Tauri owns the app delegate, so the two delegate methods that receive the device token are added
// to its class at launch. The token goes to Rust (lib.rs), which hands it to the Lamio page.
// A touched notification opens the page it is about: the server puts it in the notification ("url"),
// it goes to Rust the same way, and the Lamio page opens it.

extern "C" void lamio_push_token_ready(const char *token);
extern "C" void lamio_open_path(const char *path);

static void lamioAddMethod(Class cls, SEL sel, id block, const char *types) {
	IMP imp = imp_implementationWithBlock(block);
	if (!class_addMethod(cls, sel, imp, types)) {
		// The delegate already has it: replace it (Tauri does not use these two today).
		method_setImplementation(class_getInstanceMethod(cls, sel), imp);
	}
}

static void lamioSetUpPush(void) {
	UIApplication *app = UIApplication.sharedApplication;
	Class cls = object_getClass(app.delegate);
	if (!cls) return;

	lamioAddMethod(cls, @selector(application:didRegisterForRemoteNotificationsWithDeviceToken:), ^(id _self, UIApplication *_app, NSData *deviceToken) {
		const unsigned char *bytes = (const unsigned char *)deviceToken.bytes;
		NSMutableString *hex = [NSMutableString stringWithCapacity:deviceToken.length * 2];
		for (NSUInteger i = 0; i < deviceToken.length; i++) [hex appendFormat:@"%02x", bytes[i]];
		lamio_push_token_ready(hex.UTF8String);
	}, "v@:@@");

	lamioAddMethod(cls, @selector(application:didFailToRegisterForRemoteNotificationsWithError:), ^(id _self, UIApplication *_app, NSError *error) {
		NSLog(@"Lamio : pas de notifications push (%@)", error.localizedDescription);
	}, "v@:@@");

	UNAuthorizationOptions options = UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge;
	[UNUserNotificationCenter.currentNotificationCenter requestAuthorizationWithOptions:options completionHandler:^(BOOL granted, NSError *error) {
		if (!granted) return;
		dispatch_async(dispatch_get_main_queue(), ^{
			[UIApplication.sharedApplication registerForRemoteNotifications];
		});
	}];
}

// The page a notification is about: the "url" of its payload. Rust checks that it is a page of Lamio
// and drops anything else.
static void lamioOpenPage(NSDictionary *payload) {
	if (![payload isKindOfClass:[NSDictionary class]]) return;
	NSString *url = payload[@"url"];
	if ([url isKindOfClass:[NSString class]]) lamio_open_path(url.UTF8String);
}

// Told by iOS when a notification is touched. On the iPhone the app owns this delegate: Tauri sets
// none, and the notification plugin, which would set its own, is only in the Mac app.
// No willPresentNotification on purpose: with the app in front, Lamio shows calls, events and mails
// itself, and iOS showing no banner then (its default) is what we want.
@interface LamioNotifications : NSObject <UNUserNotificationCenterDelegate>
@end

@implementation LamioNotifications

- (void)userNotificationCenter:(UNUserNotificationCenter *)center didReceiveNotificationResponse:(UNNotificationResponse *)response withCompletionHandler:(void (^)(void))completionHandler {
	lamioOpenPage(response.notification.request.content.userInfo);
	completionHandler();
}

@end

// iOS only keeps a weak reference to the delegate: this one keeps it alive as long as the app.
static LamioNotifications *lamioNotifications;

int main(int argc, char * argv[]) {
	@autoreleasepool {
		[NSNotificationCenter.defaultCenter addObserverForName:UIApplicationDidFinishLaunchingNotification object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
			// Set before iOS is asked anything, so the touch that launched the app is not missed.
			lamioNotifications = [[LamioNotifications alloc] init];
			UNUserNotificationCenter.currentNotificationCenter.delegate = lamioNotifications;
			// The app was closed and a touched notification launched it: iOS gives that notification here
			// (and usually to the delegate too: the same page twice is harmless).
			lamioOpenPage(note.userInfo[UIApplicationLaunchOptionsRemoteNotificationKey]);
			lamioSetUpPush();
		}];
	}
	ffi::start_app();
	return 0;
}
