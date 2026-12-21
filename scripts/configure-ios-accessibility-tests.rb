require 'xcodeproj'
project = Xcodeproj::Project.open('ios/App/App.xcodeproj')
app = project.targets.find { |t| t.name == 'App' } or abort 'App target missing'
test = project.new_target(:ui_test_bundle, 'SongsealAccessibilityTests', :ios, '16.0')
test.add_dependency(app)
test.build_configurations.each do |config|
  config.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = 'app.songseal.mobile.accessibilitytests'
  config.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'
  config.build_settings['SWIFT_VERSION'] = '5.0'
  config.build_settings['PRODUCT_NAME'] = 'SongsealAccessibilityTests'
  config.build_settings['EXECUTABLE_NAME'] = 'SongsealAccessibilityTests'
  config.build_settings['TEST_TARGET_NAME'] = 'App'
end
group = project.main_group.new_group('QualificationTests')
file = group.new_file('../../scripts/SongsealAccessibilityTests.swift')
test.source_build_phase.add_file_reference(file)
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.add_build_target(test, false)
scheme.add_test_target(test)
scheme.set_launch_target(app)
scheme.save_as(project.path, 'SongsealAccessibility', true)
